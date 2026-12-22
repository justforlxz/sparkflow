import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getDb } from "@/lib/db";
import { createGateway } from "@/modules/gateway/service";
import { listLibrary } from "@/modules/extraction/service";
import type { ExtractedImage, ExtractionHandler } from "@/modules/extraction/types";

/**
 * 数据层不变量的集成验证（docs/prd/12、ADR 0014 第 2 节）：进度总数、部分失败入库与运行过滤。
 *
 * 这些断言都落在真实 PostgreSQL 上：它们依赖唯一约束、外键级联与真实 SQL 条件，
 * 用内存替身测不出来。
 *
 * 走 HTTP 路由的接口级判据（含「zod 不吞业务子码」）在 `tests/e2e/library.spec.ts` 里；
 * 这里只到 service 层。
 *
 * 文案版本与发布记录的用例随功能下线删除（ADR 0012 第 3 条、MKACG-976）。
 */

const COLLECTION_IDS: string[] = [];
const GATEWAY_IDS: string[] = [];
/** 总资源库里的照片：删资源夹不会带走它们（AC-POOL-4），用例自己清理。 */
const POOL_ASSET_IDS: string[] = [];

async function createCollectionWithAssets(count: number): Promise<{ id: string; assetIds: string[] }> {
  const db = getDb();
  const collection = await db.mediaCollection.create({
    data: { name: `集成-素材库-${randomUUID().slice(0, 8)}` },
    select: { id: true },
  });
  COLLECTION_IDS.push(collection.id);

  const assetIds: string[] = [];
  for (let index = 0; index < count; index += 1) {
    // 照片先进总资源库，再建关联（ADR 0012 第 1 条）。
    const asset = await db.mediaAsset.create({
      data: {
        storageKey: `media-assets/asset-${index}-${randomUUID()}.png`,
        fileName: `asset-${index}.png`,
        mimeType: "image/png",
        size: 1,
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
  if ((await getDb().agentConfig.findUnique({ where: { type: "image" }, select: { gatewayId: true } }))?.gatewayId) {
    return;
  }
  const gateway = await createGateway({
    name: `集成-提取网关-${randomUUID().slice(0, 8)}`,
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

beforeAll(async () => {
  await bindImageAgentToMockGateway();
});

afterAll(async () => {
  const db = getDb();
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

describe("AC-14-5.4 进度总数 = 1（融合）+ 类别数（接口层给得出）", () => {
  test("2 张原图 × 2 个类别，创建响应的 progress.total 就是 3", async () => {
    const { id, assetIds } = await createCollectionWithAssets(2);
    const { createExtraction } = await import("@/modules/extraction/service");

    const run = await createExtraction(id, {
      sourceAssetIds: assetIds,
      categories: ["pattern", "texture"],
    });

    expect(run.progress).toEqual({ done: 0, total: 3 });
    expect(run.status).toBe("queued");
    expect(run.categories).toEqual(["pattern", "texture"]);
  });

  test("勾选的原图不属于这个资源夹时拒绝，不写运行记录", async () => {
    const { id } = await createCollectionWithAssets(2);
    const { id: otherId } = await createCollectionWithAssets(1);
    const { createExtraction } = await import("@/modules/extraction/service");

    await expect(
      createExtraction(otherId, {
        sourceAssetIds: [`${id}-not-an-asset`, `${id}-not-an-asset-2`],
        categories: ["pattern"],
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  test("AC-14-2.5（service 层）只传 1 张原图：抛 SOURCE_COUNT_OUT_OF_RANGE，不写运行记录", async () => {
    const { id, assetIds } = await createCollectionWithAssets(2);
    const { createExtraction } = await import("@/modules/extraction/service");

    await expect(
      createExtraction(id, { sourceAssetIds: [assetIds[0] as string], categories: ["pattern"] }),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      status: 400,
      details: { code: "SOURCE_COUNT_OUT_OF_RANGE" },
    });
    expect(await getDb().extractionRun.count({ where: { collectionId: id } })).toBe(0);
  });

  test("AC-14-2.5（service 层）传 6 张原图：抛 SOURCE_COUNT_OUT_OF_RANGE，不写运行记录", async () => {
    const { id, assetIds } = await createCollectionWithAssets(6);
    const { createExtraction } = await import("@/modules/extraction/service");

    await expect(
      createExtraction(id, { sourceAssetIds: assetIds, categories: ["pattern"] }),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      status: 400,
      details: { code: "SOURCE_COUNT_OUT_OF_RANGE" },
    });
    expect(await getDb().extractionRun.count({ where: { collectionId: id } })).toBe(0);
  });

  test("旧类别 topdown 不能用于新提取（AC-14-12.1）", async () => {
    const { id, assetIds } = await createCollectionWithAssets(2);
    const { createExtraction } = await import("@/modules/extraction/service");

    await expect(
      createExtraction(id, { sourceAssetIds: assetIds, categories: ["topdown"] }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });
});

describe("AC-LIB-2 部分失败：成功的照常入库，整体记 partial", () => {
  test("2 类里 1 类失败 → 1 条素材入库，运行 partial 且带失败原因", async () => {
    // 队列是全局的：先清掉其它用例留下的排队运行，确保这一轮认领的就是本用例的。
    await getDb().extractionRun.deleteMany({ where: { status: "queued" } });
    const { id, assetIds } = await createCollectionWithAssets(2);
    const { createExtraction, listExtractionRuns } = await import("@/modules/extraction/service");
    const { extractionStore } = await import("@/modules/extraction/repo");
    const { createExtractionRunner } = await import("@/modules/extraction/runner");
    const { AGENT } = await import("./support/agent");

    await createExtraction(id, { sourceAssetIds: assetIds, categories: ["pattern", "texture"] });

    const handler: ExtractionHandler = {
      async run() {
        const images: ExtractedImage[] = [
          {
            bytes: Buffer.from("png"),
            mimeType: "image/png",
            category: "pattern",
            sortOrder: 1,
            watermarkRemoved: true,
            watermarkNote: null,
          },
        ];
        const failures = [
          {
            category: "texture",
            code: "UPSTREAM_REJECTED",
            message: "上游不接受这个模型",
          },
        ];
        // 融合必产出平面图（ADR 0014 第 2 节）：这一条用例只关心派生阶段的 partial。
        return {
          images,
          failures,
          skipped: [],
          flatImage: { bytes: Buffer.from("flat"), mimeType: "image/png", width: 20, height: 20 },
        };
      },
    };

    const runner = createExtractionRunner({
      store: extractionStore,
      files: {
        write: async (_runId, images) =>
          images.map((image, index) => ({
            storageKey: `library-assets/test/${randomUUID()}-${index}.png`,
            fileName: `${index}.png`,
            mimeType: image.mimeType,
            width: null,
            height: null,
            category: image.category,
            sortOrder: image.sortOrder,
            watermarkRemoved: image.watermarkRemoved,
            watermarkNote: image.watermarkNote,
            seamScore: image.seamScore ?? null,
            seamPass: image.seamPass ?? null,
          })),
        writeFlat: async (_runId, flat) =>
          `library-assets/test/${randomUUID()}-flat.${flat.mimeType.split("/")[1]}`,
        discard: async () => {},
      },
      handler,
      loadCollection: async () => ({
        id,
        platform: null,
        sourceTitle: null,
        sourceBody: null,
        assets: assetIds.map((assetId, index) => ({
          id: assetId,
          fileName: `asset-${index}.png`,
          mimeType: "image/png",
        })),
      }),
      loadSourceImage: async () => ({ bytes: Buffer.from("src"), mimeType: "image/png" }),
      loadAgent: async () => AGENT,
    });

    const outcome = await runner.runOnce();
    expect(outcome).toMatchObject({ ran: true, status: "partial" });

    const [run] = await listExtractionRuns(id);
    expect(run?.status).toBe("partial");
    expect(run?.progress).toBeNull();
    expect(run?.error?.failures).toHaveLength(1);

    const library = await listLibrary(id);
    expect(library.total).toBe(1);
    // 失败的那一类没有产物、也没有跳过条目，不占分组。
    expect(library.groups.map((group) => group.category)).toEqual(["pattern"]);
  });
});

/**
 * 去水印的结局要一路带到界面（MKACG-1004、AC-WM-3）：落盘 → 入库 → 视图回读。
 * 用真实的落盘与真实 PostgreSQL 断言两列确实写进去了，内存替身测不出「列没写」。
 */
describe("AC-WM-3 素材记录带上「是否去水印」与原因", () => {
  test("AC-WM-3 未去水印的素材入库后，视图回读到 watermarkRemoved=false 与原因", async () => {
    const { id, assetIds } = await createCollectionWithAssets(2);
    const { createExtraction, listLibrary } = await import("@/modules/extraction/service");
    const { extractionStore } = await import("@/modules/extraction/repo");
    const { removeLibraryFile, writeLibraryImages } = await import("@/modules/extraction/storage");

    const run = await createExtraction(id, {
      sourceAssetIds: assetIds,
      categories: ["pattern"],
    });

    const note = "未去水印：底部 10% 条带里主体像素占 80.0%，裁掉会切掉主体，已保留原图";
    const bytes = await sharp({
      create: { width: 20, height: 20, channels: 3, background: { r: 245, g: 243, b: 238 } },
    })
      .png()
      .toBuffer();

    const written = await writeLibraryImages(run.id, [
      {
        bytes,
        mimeType: "image/png",
        width: 20,
        height: 20,
        category: "pattern",
        sortOrder: 1,
        watermarkRemoved: false,
        watermarkNote: note,
      },
    ]);

    try {
      await extractionStore.saveAssets(run.id, id, written);

      const library = await listLibrary(id);
      const item = library.groups.flatMap((group) => group.items)[0];
      expect(item).toMatchObject({ watermarkRemoved: false, watermarkNote: note });
    } finally {
      for (const asset of written) await removeLibraryFile(asset.storageKey);
    }
  });
});

/**
 * 重跑不叠加（MKACG-1007 AC-UX-3）：同一（运行 × 类别）只保留最新一条产物，旧行与旧文件一起走。
 * 依赖真实 PostgreSQL 的事务与唯一索引：内存替身测不出「删旧行 + 写新行」是不是同一笔。
 */
describe("AC-UX-3 同一（运行 × 类别）只保留最新产物", () => {
  test("同一格连写两次：库里仍是 1 条、旧素材被顶掉、旧文件交出去删掉", async () => {
    const { id, assetIds } = await createCollectionWithAssets(2);
    const { createExtraction } = await import("@/modules/extraction/service");
    const { extractionStore } = await import("@/modules/extraction/repo");
    const { removeLibraryFile, writeLibraryImages } = await import("@/modules/extraction/storage");

    const run = await createExtraction(id, { sourceAssetIds: assetIds, categories: ["pattern"] });

    const bytes = await sharp({
      create: { width: 20, height: 20, channels: 3, background: { r: 245, g: 243, b: 238 } },
    })
      .png()
      .toBuffer();

    async function writeOnce(): Promise<string> {
      const written = await writeLibraryImages(run.id, [
        {
          bytes,
          mimeType: "image/png",
          width: 20,
          height: 20,
          category: "pattern",
          sortOrder: 1,
          watermarkRemoved: true,
          watermarkNote: null,
        },
      ]);
      const saved = await extractionStore.saveAssets(run.id, id, written);
      // 被顶掉的旧文件由调用方删掉（runner 就是这么做的）。
      for (const storageKey of saved.replacedStorageKeys) await removeLibraryFile(storageKey);
      return written[0]?.storageKey as string;
    }

    const firstKey = await writeOnce();
    const first = await listLibrary(id);
    expect(first.total).toBe(1);
    const firstAssetId = first.groups[0]?.items[0]?.id;
    expect(firstAssetId).toBeDefined();

    await writeOnce();
    const second = await listLibrary(id);
    // 条数不增加：同一（运行 × 类别）只留最新一条（AC-UX-3）。
    expect(second.total).toBe(1);
    expect(second.groups[0]?.items[0]?.id).not.toBe(firstAssetId);
    expect(second.groups[0]?.items[0]?.id).not.toBe(firstAssetId);
    // 旧素材的文件已经删掉，磁盘不残留。
    const { readFile } = await import("node:fs/promises");
    const { resolveStoragePath } = await import("@/lib/storage");
    await expect(readFile(resolveStoragePath(firstKey))).rejects.toThrow();
  });
});
