import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { StageError } from "@/lib/job-failure";
import { getDb } from "@/lib/db";
import { resolveStoragePath } from "@/lib/storage";
import { AGENT } from "./support/agent";
import { createGateway } from "@/modules/gateway/service";
import { EXTRACTION_ERROR_CODES } from "@/modules/extraction/constants";
import { createExtractionRunner } from "@/modules/extraction/runner";
import { extractionStore } from "@/modules/extraction/repo";
import { createExtraction } from "@/modules/extraction/service";
import { libraryAssetWriter, removeLibraryFile } from "@/modules/extraction/storage";
import type { ExtractionHandler, FlatImage } from "@/modules/extraction/types";

/**
 * 融合第一段的落库不变量（ADR 0014 第 2 节、AC-14-3.3、AC-14-4.3）。
 *
 * 这些断言都落在真实 PostgreSQL + 真实磁盘上：`flat_image_key` 是一列真实数据，
 * 「失败不留半成品」依赖真实的外键与 SQL 条件，内存替身测不出来。
 *
 * 融合本身（读图 → 写描述 → 重绘）的串行顺序与提示词在
 * `src/modules/image-generation/fusion.test.ts` 里锁；这里只锁「跑完之后库里与磁盘上是什么」。
 */

const COLLECTION_IDS: string[] = [];
const GATEWAY_IDS: string[] = [];
const POOL_ASSET_IDS: string[] = [];

async function createCollectionWithAssets(count: number): Promise<{ id: string; assetIds: string[] }> {
  const db = getDb();
  const collection = await db.mediaCollection.create({
    data: { name: `集成-融合-${randomUUID().slice(0, 8)}` },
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
  const current = await getDb().agentConfig.findUnique({
    where: { type: "image" },
    select: { gatewayId: true },
  });
  if (current?.gatewayId) return;
  const gateway = await createGateway({
    name: `集成-融合网关-${randomUUID().slice(0, 8)}`,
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

/** 一张真实可解码的 PNG：AC-14-3.3 要断言文件「存在且可读」。 */
async function flatPng(): Promise<FlatImage> {
  const bytes = await sharp({
    create: { width: 32, height: 24, channels: 3, background: { r: 245, g: 243, b: 238 } },
  })
    .png()
    .toBuffer();
  return { bytes, mimeType: "image/png", width: 32, height: 24 };
}

/** 队列是全局的：先清掉别的用例留下的排队运行，确保这一轮认领的就是本用例的。 */
async function claimOwnRun(): Promise<void> {
  await getDb().extractionRun.deleteMany({ where: { status: "queued" } });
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

describe("AC-14-3.3 平面图落盘并记到运行上", () => {
  test("运行结束后 flat_image_key 非空，文件存在且可读，类型是图片", async () => {
    await claimOwnRun();
    const { id, assetIds } = await createCollectionWithAssets(2);
    const run = await createExtraction(id, {
      sourceAssetIds: assetIds,
      categories: ["pattern"],
    });

    const flat = await flatPng();
    const handler: ExtractionHandler = {
      async run() {
        // 这一条只关心平面图：类别判定为不存在，运行以 empty 收场，素材库为空。
        return {
          images: [],
          failures: [],
          skipped: [{ category: "pattern", reason: "不存在：画面里没有图案" }],
          flatImage: flat,
        };
      },
    };

    const runner = createExtractionRunner({
      store: extractionStore,
      // 真实落盘：平面图走的是 `library-assets/<runId>/flat.<ext>`。
      files: libraryAssetWriter,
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

    const flatImageKey = await (async () => {
      expect(await runner.runOnce()).toMatchObject({ ran: true, status: "empty" });
      const row = await getDb().extractionRun.findUnique({
        where: { id: run.id },
        select: { flatImageKey: true },
      });
      return row?.flatImageKey ?? null;
    })();

    try {
      expect(flatImageKey).toBeTruthy();
      const key = flatImageKey as string;
      // 平面图与素材在同一个运行目录，但不是素材：文件名固定为 flat。<ext>。
      expect(key).toBe(`library-assets/${run.id}/flat.png`);
      // 扩展名就是类型：png 属于 image/。
      expect(`image/${key.split(".").pop()}`).toMatch(/^image\//);

      const written = await readFile(resolveStoragePath(key));
      expect(written.length).toBe(flat.bytes.length);
      expect(written.equals(flat.bytes)).toBe(true);
      // 文件真的是图片：再解一次码，确认写进去的字节没被截断。
      const metadata = await sharp(written).metadata();
      expect(metadata.format).toBe("png");
    } finally {
      if (flatImageKey) await removeLibraryFile(flatImageKey);
    }
  });
});

describe("AC-14-4.3 融合失败不留半成品", () => {
  test("运行记 failed + FUSION_FAILED：library_asset 该运行下 0 行，flat_image_key 为 NULL", async () => {
    await claimOwnRun();
    const { id, assetIds } = await createCollectionWithAssets(2);
    const run = await createExtraction(id, {
      sourceAssetIds: assetIds,
      categories: ["pattern"],
    });

    const handler: ExtractionHandler = {
      async run() {
        // 融合失败：处理器直接抛错，不交回任何产出（AC-14-4.1、AC-14-4.2）。
        throw new StageError(EXTRACTION_ERROR_CODES.fusionFailed, "融合读图失败：图片理解网关返回 500");
      },
    };

    const runner = createExtractionRunner({
      store: extractionStore,
      files: libraryAssetWriter,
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

    expect(await runner.runOnce()).toMatchObject({ ran: true, runId: run.id, status: "failed" });

    const row = await getDb().extractionRun.findUnique({
      where: { id: run.id },
      select: { status: true, flatImageKey: true, error: true },
    });
    expect(row?.status).toBe("failed");
    expect(row?.flatImageKey).toBeNull();
    const error = row?.error as { code: string; message: string } | null;
    expect(error?.code).toBe(EXTRACTION_ERROR_CODES.fusionFailed);
    expect(error?.message).toContain("融合读图失败");

    // 关键断言：这条运行下一条素材都没有。
    expect(await getDb().libraryAsset.count({ where: { extractionRunId: run.id } })).toBe(0);
  });
});
