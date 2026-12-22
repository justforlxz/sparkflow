import { randomUUID } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getDb } from "@/lib/db";
import { resolveStoragePath } from "@/lib/storage";
import { AGENT } from "./support/agent";
import { createGateway } from "@/modules/gateway/service";
import { findCategory } from "@/modules/extraction/categories";
import { createExtractionRunner } from "@/modules/extraction/runner";
import { extractionStore } from "@/modules/extraction/repo";
import { evaluateSeamOfBuffer } from "@/modules/extraction/seamless";
import { createExtraction } from "@/modules/extraction/service";
import { libraryAssetWriter, removeLibraryFile } from "@/modules/extraction/storage";
import type { ExtractionHandler } from "@/modules/extraction/types";
import type { VisionAnalyzer } from "@/modules/gateway/vision";
import type { GenerateImageInput, ImageGenerator } from "@/modules/image-generation/adapters/types";
import { extractImages } from "@/modules/image-generation/extraction";
import { compressForReferenceImage } from "@/modules/image-generation/compress";
import { FUSION_DESCRIBE_MARK, FUSION_REDRAW_MARK } from "@/modules/image-generation/fusion";
import { MATERIAL_PROMPT_MARK } from "@/modules/image-generation/material";

/**
 * 第二段「派生」的落库不变量（ADR 0014 第 2 节、AC-14-5.3 / 5.4、AC-14-6.2、AC-14-7.6、
 * AC-14-8.1、AC-14-9.1 / 9.2）。
 *
 * 这些断言都落在真实 PostgreSQL + 真实磁盘上：条目是「运行 × 类别」的唯一索引，
 * 「只保留最新一行」与「旧文件被清理」依赖真实的事务与真实文件系统，内存替身测不出来。
 *
 * 处理器用**真实的 `extractImages`**：只有走生产接线，才能证明「派生读的是平面图」与
 * 「四方连续判定读的是产物像素」。生成器与视觉模型换成按固定脚本回答的假实现（不消耗额度）。
 */

const COLLECTION_IDS: string[] = [];
const GATEWAY_IDS: string[] = [];
const POOL_ASSET_IDS: string[] = [];
const WRITTEN_KEYS: string[] = [];

/** 视觉判定为不存在时回给调用方的原话：要原样落到 `extraction_item.skip_reason`（AC-14-6.2）。 */
const ABSENT_REASON = "不存在：这张平面图上没有重复的材质纹理";

/** 原图字节：融合只要求它能被 sharp 解出来（拼图与压缩各用一次）。 */
const SOURCE_PNG = await sharp({
  create: { width: 48, height: 32, channels: 3, background: { r: 200, g: 205, b: 210 } },
})
  .png()
  .toBuffer();

/**
 * 左右渐变的 PNG：左右边缘差得远，四方连续一定判不通过。
 * 用它当产物，才能同时断言「判定结论与独立重算一致」（AC-14-7.6）与「判定不通过也保留产物」（AC-14-8.1）。
 */
async function gradientPng(): Promise<Buffer> {
  const width = 64;
  const height = 64;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = Math.round((x / (width - 1)) * 255);
      const index = (y * width + x) * 3;
      raw[index] = value;
      raw[index + 1] = value;
      raw[index + 2] = value;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

interface Counted extends ImageGenerator {
  calls: GenerateImageInput[];
}

/** 出图端口：每次调用都交回一张真实的渐变 PNG，记下调用参数供断言。 */
function countingGenerator(): Counted {
  const calls: GenerateImageInput[] = [];
  return {
    calls,
    async generate(input) {
      calls.push(input);
      const bytes = await gradientPng();
      return [{ bytes, mimeType: "image/png", width: 64, height: 64 }];
    },
  };
}

/** 融合的重绘与派生阶段的生图分开数：融合必占 1 次（AC-14-3.2）。 */
function derivationCalls(generator: Counted): GenerateImageInput[] {
  return generator.calls.filter((call) => !call.prompt.includes(FUSION_REDRAW_MARK));
}

/** 视觉端口：融合写描述、材质描述各回一句固定文本；`absent` 里的类别回答「不存在」。 */
function scriptedVision(absent: readonly string[] = []): VisionAnalyzer {
  return {
    async analyzeImage(input) {
      if (input.prompt.includes(FUSION_DESCRIBE_MARK)) return "方形桌垫，深灰底色，中央一只白色卡通猫";
      if (input.prompt.includes(MATERIAL_PROMPT_MARK)) return "深灰色织物，表面有细密斜纹";
      const missing = absent.some((category) => {
        const question = findCategory(category)?.presenceQuestion;
        return question !== undefined && input.prompt.includes(question);
      });
      return missing ? ABSENT_REASON : "存在：目标位于画面中央";
    },
  };
}

/** 真实的派生处理器：只把「生成器 / 视觉」换成脚本化的假实现，其余全部走生产代码。 */
function handlerWith(generator: Counted, absent: readonly string[] = []): ExtractionHandler {
  return { run: (context) => extractImages(context, { generator, vision: scriptedVision(absent) }) };
}

async function createCollectionWithAssets(count: number): Promise<{ id: string; assetIds: string[] }> {
  const db = getDb();
  const collection = await db.mediaCollection.create({
    data: { name: `集成-派生-${randomUUID().slice(0, 8)}` },
    select: { id: true },
  });
  COLLECTION_IDS.push(collection.id);

  const assetIds: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const asset = await db.mediaAsset.create({
      data: {
        storageKey: `media-assets/asset-${index}-${randomUUID()}.png`,
        fileName: `asset-${index}.png`,
        mimeType: "image/png",
        size: SOURCE_PNG.length,
      },
      select: { id: true },
    });
    await db.collectionAsset.create({
      data: { collectionId: collection.id, assetId: asset.id, sortOrder: index },
    });
    POOL_ASSET_IDS.push(asset.id);
    assetIds.push(asset.id);
  }
  return { id: collection.id, assetIds };
}

async function bindImageAgentToMockGateway(): Promise<void> {
  const current = await getDb().agentConfig.findUnique({
    where: { type: "image" },
    select: { gatewayId: true },
  });
  if (current?.gatewayId) return;
  const gateway = await createGateway({
    name: `集成-派生网关-${randomUUID().slice(0, 8)}`,
    protocol: "magpie-mcp",
    baseUrl: "https://example.com",
    apiKey: "test-key",
  });
  GATEWAY_IDS.push(gateway.id);
  await getDb().agentConfig.update({
    where: { type: "image" },
    data: { gatewayId: gateway.id, gatewayModelId: null },
  });
}

/** 队列是全局的：先清掉别的用例留下的排队运行，确保这一轮认领的就是本用例的。 */
async function claimOwnRun(): Promise<void> {
  await getDb().extractionRun.deleteMany({ where: { status: "queued" } });
}

function runnerFor(
  collectionId: string,
  assetIds: readonly string[],
  handler: ExtractionHandler,
) {
  return createExtractionRunner({
    store: extractionStore,
    files: libraryAssetWriter,
    handler,
    loadCollection: async () => ({
      id: collectionId,
      platform: null,
      sourceTitle: null,
      sourceBody: null,
      assets: assetIds.map((assetId, index) => ({
        id: assetId,
        fileName: `asset-${index}.png`,
        mimeType: "image/png",
      })),
    }),
    loadSourceImage: async () => ({ bytes: SOURCE_PNG, mimeType: "image/png" }),
    loadAgent: async () => AGENT,
  });
}

/** 跑一条运行，并把它的产物文件登记下来，用例结束后统一删掉。 */
async function runOnce(
  collectionId: string,
  assetIds: readonly string[],
  handler: ExtractionHandler,
  expectedStatus: string,
): Promise<string> {
  await claimOwnRun();
  const run = await createExtraction(collectionId, {
    sourceAssetIds: [...assetIds],
    categories: ["pattern", "texture"],
  });
  const outcome = await runnerFor(collectionId, assetIds, handler).runOnce();
  expect(outcome).toMatchObject({ ran: true, runId: run.id, status: expectedStatus });

  const assets = await getDb().libraryAsset.findMany({
    where: { extractionRunId: run.id },
    select: { storageKey: true },
  });
  for (const asset of assets) WRITTEN_KEYS.push(asset.storageKey);
  const flat = await getDb().extractionRun.findUnique({
    where: { id: run.id },
    select: { flatImageKey: true },
  });
  if (flat?.flatImageKey) WRITTEN_KEYS.push(flat.flatImageKey);
  return run.id;
}

beforeAll(async () => {
  await bindImageAgentToMockGateway();
});

afterAll(async () => {
  const db = getDb();
  for (const storageKey of WRITTEN_KEYS.splice(0)) await removeLibraryFile(storageKey);
  await db.agentConfig.updateMany({ where: { type: "image" }, data: { gatewayId: null } });
  for (const id of COLLECTION_IDS.splice(0)) {
    await db.mediaCollection.deleteMany({ where: { id } });
  }
  for (const id of POOL_ASSET_IDS.splice(0)) {
    await db.mediaAsset.deleteMany({ where: { id } });
  }
  for (const id of GATEWAY_IDS.splice(0)) {
    await db.gateway.deleteMany({ where: { id } });
  }
});

describe("AC-14-5.3 AC-14-5.4 成功运行后该运行下恰两条条目", () => {
  test("条目恰 2 行（pattern / texture），progress.total = 1 + 2 = 3", async () => {
    await claimOwnRun();
    const { id, assetIds } = await createCollectionWithAssets(2);
    const run = await createExtraction(id, {
      sourceAssetIds: assetIds,
      categories: ["pattern", "texture"],
    });

    // 接口层立刻给得出「1（融合）+ 类别数」（AC-14-5.4）。
    expect(run.progress).toEqual({ done: 0, total: 3 });

    const generator = countingGenerator();
    expect(await runnerFor(id, assetIds, handlerWith(generator)).runOnce()).toMatchObject({
      ran: true,
      runId: run.id,
      status: "succeeded",
    });

    const items = await getDb().extractionItem.findMany({
      where: { extractionRunId: run.id },
      select: { category: true, status: true, libraryAssetId: true },
      orderBy: { category: "asc" },
    });
    // 一次运行只留「运行 × 类别」两条，类别就是登记表里那两类（AC-14-5.3）。
    expect(items.map((item) => item.category)).toEqual(["pattern", "texture"]);
    expect(items.map((item) => item.status)).toEqual(["succeeded", "succeeded"]);
    // 条目指向产出的素材：界面靠这个 id 取图。
    for (const item of items) expect(item.libraryAssetId).toBeTruthy();

    // 派生两次重绘的参考图，逐字节就是「平面图压缩后的 data URL」（AC-14-5.2）：
    // 换成任何一张原图，这里都对不上。
    const flatImageKey = (
      await getDb().extractionRun.findUnique({
        where: { id: run.id },
        select: { flatImageKey: true },
      })
    )?.flatImageKey as string;
    WRITTEN_KEYS.push(flatImageKey);
    const expectedReference = await compressForReferenceImage(
      await readFile(resolveStoragePath(flatImageKey)),
    );
    const derivations = generator.calls.filter(
      (call) => !call.prompt.includes(FUSION_REDRAW_MARK),
    );
    expect(derivations).toHaveLength(2);
    for (const call of derivations) expect(call.image).toBe(expectedReference);
  });
});

describe("AC-14-6.2 判定为不存在时该类别记 skipped 并保存模型原话", () => {
  test("texture 判定为不存在：status = skipped、skip_reason 是模型原话、没有产图", async () => {
    await claimOwnRun();
    const { id, assetIds } = await createCollectionWithAssets(2);
    const run = await createExtraction(id, {
      sourceAssetIds: assetIds,
      categories: ["pattern", "texture"],
    });

    const generator = countingGenerator();
    expect(await runnerFor(id, assetIds, handlerWith(generator, ["texture"])).runOnce()).toMatchObject({
      ran: true,
      runId: run.id,
      status: "succeeded",
    });

    const items = await getDb().extractionItem.findMany({
      where: { extractionRunId: run.id },
      select: { category: true, status: true, skipReason: true, libraryAssetId: true },
      orderBy: { category: "asc" },
    });
    const skipped = items.find((item) => item.category === "texture");
    expect(skipped?.status).toBe("skipped");
    expect(skipped?.skipReason).toBe(ABSENT_REASON);
    expect(skipped?.libraryAssetId).toBeNull();
    // 跳过的类别不发起图生图：整轮派生只出 pattern 这一张。
    expect(derivationCalls(generator)).toHaveLength(1);
    expect(await getDb().libraryAsset.count({ where: { extractionRunId: run.id } })).toBe(1);
  });
});

describe("AC-14-7.6 AC-14-8.1 判定结论落库且读的是真实像素", () => {
  test("seam_score / seam_pass 与对同一产物文件独立重算的结果一致；判定不通过也保留产物", async () => {
    await claimOwnRun();
    const { id, assetIds } = await createCollectionWithAssets(2);
    const run = await createExtraction(id, {
      sourceAssetIds: assetIds,
      categories: ["pattern", "texture"],
    });

    expect(await runnerFor(id, assetIds, handlerWith(countingGenerator())).runOnce()).toMatchObject({
      ran: true,
      runId: run.id,
      status: "succeeded",
    });

    const assets = await getDb().libraryAsset.findMany({
      where: { extractionRunId: run.id },
      select: { category: true, storageKey: true, seamScore: true, seamPass: true },
      orderBy: { category: "asc" },
    });
    expect(assets.map((asset) => asset.category)).toEqual(["pattern", "texture"]);

    for (const asset of assets) {
      WRITTEN_KEYS.push(asset.storageKey);
      // 独立重算：读落盘的那份字节，走同一条判定纯函数。
      const bytes = await readFile(resolveStoragePath(asset.storageKey));
      const recomputed = await evaluateSeamOfBuffer(bytes);
      expect(asset.seamScore, `${asset.category} 的 seam_score 与重算结果一致`).toBe(
        recomputed.score,
      );
      expect(asset.seamPass, `${asset.category} 的 seam_pass 与重算结果一致`).toBe(
        recomputed.pass,
      );
      // 渐变图一定判不通过：产物照样落库，只是被标记（AC-14-8.1）。
      expect(recomputed.pass).toBe(false);
      expect(asset.seamPass).toBe(false);
      // 文件真的在：判定不通过不删产物。
      await expect(access(resolveStoragePath(asset.storageKey))).resolves.toBeUndefined();
    }
  });
});

describe("AC-14-9.1 AC-14-9.2 单类重跑只影响该类", () => {
  test("重跑 pattern 只调 1 次图生图，texture 的行 id 不变；该类别只留最新一行且旧文件被清理", async () => {
    // 第一次：两类都跑，留下 pattern 与 texture 两条产物。
    const { id, assetIds } = await createCollectionWithAssets(2);
    const firstRunId = await runOnce(id, assetIds, handlerWith(countingGenerator()), "succeeded");

    const firstItems = await getDb().extractionItem.findMany({
      where: { extractionRunId: firstRunId },
      select: { id: true, category: true },
      orderBy: { category: "asc" },
    });
    const firstAssets = await getDb().libraryAsset.findMany({
      where: { extractionRunId: firstRunId },
      select: { id: true, category: true, storageKey: true },
      orderBy: { category: "asc" },
    });
    for (const asset of firstAssets) WRITTEN_KEYS.push(asset.storageKey);
    const textureItemId = firstItems.find((item) => item.category === "texture")?.id;
    const textureAssetId = firstAssets.find((asset) => asset.category === "texture")?.id;
    expect(textureItemId).toBeTruthy();
    expect(textureAssetId).toBeTruthy();

    // 第二次：只重跑 pattern（单类重新提取，ADR 0014 第 3 节）。
    await claimOwnRun();
    const rerun = await createExtraction(id, {
      sourceAssetIds: assetIds,
      categories: ["pattern"],
    });
    const generator = countingGenerator();
    expect(await runnerFor(id, assetIds, handlerWith(generator)).runOnce()).toMatchObject({
      ran: true,
      runId: rerun.id,
      status: "succeeded",
    });

    // 只重跑目标类：图生图只调用 1 次（融合那 1 次重绘不算）。
    expect(derivationCalls(generator)).toHaveLength(1);

    // 另一类的产物行 id 不变：新的运行不碰上一次运行的条目与素材。
    const textureItemAfter = await getDb().extractionItem.findUnique({
      where: { id: textureItemId as string },
      select: { id: true, extractionRunId: true },
    });
    expect(textureItemAfter).toMatchObject({ id: textureItemId, extractionRunId: firstRunId });
    expect(
      await getDb().libraryAsset.findUnique({ where: { id: textureAssetId as string } }),
    ).not.toBeNull();

    // 该类别只保留最新一行：重跑只写这一类的一条条目，不会在同一运行里堆第二条。
    const rerunItems = await getDb().extractionItem.findMany({
      where: { extractionRunId: rerun.id },
      select: { category: true },
    });
    expect(rerunItems.map((item) => item.category)).toEqual(["pattern"]);

    // 旧产物被最新的替换、源文件被清理：同一（运行 × 类别）再写一次时，
    // 旧行与它的文件一起走（与 AC-UX-3 同一条替换语义，这里用真实文件断言）。
    const [rerunAsset] = await getDb().libraryAsset.findMany({
      where: { extractionRunId: rerun.id, category: "pattern" },
      select: { id: true, storageKey: true },
    });
    const supersededKey = rerunAsset?.storageKey as string;
    WRITTEN_KEYS.push(supersededKey);

    const replacement = await (async () => {
      const bytes = await gradientPng();
      const written = await libraryAssetWriter.write(rerun.id, [
        {
          bytes,
          mimeType: "image/png",
          width: 64,
          height: 64,
          category: "pattern",
          sortOrder: 1,
          watermarkRemoved: true,
          watermarkNote: null,
          seamScore: 0,
          seamPass: true,
        },
      ]);
      const saved = await extractionStore.saveAssets(rerun.id, id, written);
      for (const storageKey of saved.replacedStorageKeys) await removeLibraryFile(storageKey);
      for (const asset of saved.assets) WRITTEN_KEYS.push(asset.storageKey);
      return saved;
    })();

    // 被顶掉的就是刚才那一行：旧文件交出去删掉了。
    expect(replacement.replacedStorageKeys).toEqual([supersededKey]);
    const rerunPatternAssets = await getDb().libraryAsset.findMany({
      where: { extractionRunId: rerun.id, category: "pattern" },
      select: { id: true },
    });
    expect(rerunPatternAssets).toHaveLength(1);
    expect(rerunPatternAssets[0]?.id).not.toBe(rerunAsset?.id);
    await expect(access(resolveStoragePath(supersededKey))).rejects.toThrow();
  });
});
