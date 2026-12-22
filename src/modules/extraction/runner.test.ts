import { describe, expect, it, vi } from "vitest";
import type { AgentSnapshot } from "@/modules/agent-config/snapshot";
import { EXTRACTION_ERROR_CODES } from "./constants";
import { createExtractionRunner } from "./runner";
import type { ExtractionStore, LibraryWriter } from "./store";
import type {
  CollectionContext,
  ExtractedImage,
  ExtractionHandler,
  ExtractionItemInput,
  ExtractionRunRecord,
  LibraryAssetInput,
  LibraryAssetRecord,
} from "./types";

const AGENT: AgentSnapshot = {
  agentType: "image",
  enabled: true,
  name: "图片提取 Agent",
  gatewayId: "gateway-1",
  protocol: "magpie-mcp",
  baseUrl: "https://example.com",
  modelId: "image-model",
  role: "提取师",
  systemPrompt: "只做提取",
  outputRequirements: "每类各出一张",
};

const COLLECTION: CollectionContext = {
  id: "collection-1",
  platform: "小红书",
  sourceTitle: "原始标题",
  sourceBody: null,
  assets: [
    { id: "asset-1", fileName: "a.png", mimeType: "image/png" },
    { id: "asset-2", fileName: "b.png", mimeType: "image/png" },
  ],
};

function run(overrides: Partial<ExtractionRunRecord> = {}): ExtractionRunRecord {
  return {
    id: "run-1",
    collectionId: "collection-1",
    status: "queued",
    categories: ["pattern", "texture"],
    sourceAssetIds: ["asset-1", "asset-2"],
    flatImageKey: null,
    progress: { done: 0, total: 3 },
    error: null,
    extraPrompt: null,
    currentCategory: null,
    createdAt: new Date("2026-11-21T00:00:00Z"),
    finishedAt: null,
    ...overrides,
  };
}

interface Harness {
  store: ExtractionStore;
  files: LibraryWriter;
  saved: LibraryAssetInput[][];
  items: ExtractionItemInput[][];
  finished: Array<{ status: string; error: unknown }>;
  /** 每次 `files.discard` 收到的 storage_key（被新产物顶掉的旧产物）。 */
  discarded: string[][];
  /** 每次 `store.updateRunFlatImage` 收到的平面图 storage_key。 */
  flatKeys: string[];
  /** 每次 `files.writeFlat` 收到的平面图字节类型。 */
  writtenFlatMime: string[];
}

/** 内存 store：只记状态变化，不碰数据库。 */
function harness(
  claimed: ExtractionRunRecord | null,
  options: { replacedStorageKeys?: string[] } = {},
): Harness {
  const saved: LibraryAssetInput[][] = [];
  const items: ExtractionItemInput[][] = [];
  const finished: Array<{ status: string; error: unknown }> = [];
  const discarded: string[][] = [];
  const flatKeys: string[] = [];
  const writtenFlatMime: string[] = [];
  const replacedStorageKeys = options.replacedStorageKeys ?? [];
  const store: ExtractionStore = {
    claimNextRun: vi.fn(async () =>
      claimed ? ({ ...claimed, status: "running" } satisfies ExtractionRunRecord) : null,
    ),
    updateRunProgress: vi.fn(async () => 1),
    updateRunFlatImage: vi.fn(async (_id: string, flatImageKey: string) => {
      flatKeys.push(flatImageKey);
      return 1;
    }),
    finishRun: vi.fn(async (_id, status, error) => {
      finished.push({ status, error });
      return 1;
    }),
    failRunningRuns: vi.fn(async () => 0),
    saveAssets: vi.fn(async (_runId: string, _collectionId: string, assets: readonly LibraryAssetInput[]) => {
      saved.push([...assets]);
      // 真实实现返回落库后的记录：条目要用它拿到 `library_asset_id`（ADR 0014 第 2 节）。
      const records = assets.map(
        (asset, index) =>
          ({
            id: `library-${index + 1}`,
            collectionId: "collection-1",
            extractionRunId: "run-1",
            category: asset.category,
            storageKey: asset.storageKey,
            fileName: asset.fileName,
            mimeType: asset.mimeType,
            width: asset.width,
            height: asset.height,
            sortOrder: asset.sortOrder,
            watermarkRemoved: asset.watermarkRemoved,
            watermarkNote: asset.watermarkNote,
            seamScore: asset.seamScore,
            seamPass: asset.seamPass,
            createdAt: new Date("2026-11-21T00:00:00Z"),
          }) satisfies LibraryAssetRecord,
      );
      return { assets: records, replacedStorageKeys };
    }),
    saveItems: vi.fn(async (_runId: string, written: readonly ExtractionItemInput[]) => {
      items.push([...written]);
    }),
  };
  const files: LibraryWriter = {
    write: vi.fn(async (_runId, images: readonly ExtractedImage[]) =>
      images.map((image, index) => ({
        storageKey: `library-assets/run-1/${index}.png`,
        fileName: image.fileName ?? `${index}.png`,
        mimeType: image.mimeType,
        width: image.width ?? null,
        height: image.height ?? null,
        category: image.category,
        sortOrder: image.sortOrder,
        watermarkRemoved: image.watermarkRemoved,
        watermarkNote: image.watermarkNote,
        seamScore: image.seamScore ?? null,
        seamPass: image.seamPass ?? null,
      })),
    ),
    discard: vi.fn(async (storageKeys: readonly string[]) => {
      discarded.push([...storageKeys]);
    }),
    writeFlat: vi.fn(async (_runId: string, flat) => {
      writtenFlatMime.push(flat.mimeType);
      return "library-assets/run-1/flat.png";
    }),
  };
  return { store, files, saved, items, finished, discarded, flatKeys, writtenFlatMime };
}

function image(category: string, sortOrder: number): ExtractedImage {
  return {
    bytes: Buffer.from("png"),
    mimeType: "image/png",
    category,
    sortOrder,
    watermarkRemoved: true,
    watermarkNote: null,
    seamScore: 1.5,
    seamPass: true,
  };
}

/** 融合产出的平面图：不是素材，没有类别与四方连续判定。 */
function flat() {
  return {
    bytes: Buffer.from("flat"),
    mimeType: "image/png",
    width: 1536,
    height: 1024,
  };
}

function makeRunner(parts: Harness, handler: ExtractionHandler) {
  return createExtractionRunner({
    store: parts.store,
    files: parts.files,
    handler,
    loadCollection: async () => COLLECTION,
    loadSourceImage: async () => ({ bytes: Buffer.from("src"), mimeType: "image/png" }),
    loadAgent: async () => AGENT,
  });
}

describe("提取运行执行器", () => {
  it("没有排队运行时不做任何事", async () => {
    const parts = harness(null);
    const runner = makeRunner(parts, { run: vi.fn() });

    expect(await runner.runOnce()).toEqual({ ran: false });
    expect(parts.store.finishRun).not.toHaveBeenCalled();
  });

  it("全部成功：素材入库，运行记 succeeded，进度清空", async () => {
    const parts = harness(run());
    const runner = makeRunner(parts, {
      run: async (context) => {
        await context.reportProgress({ done: 2, total: 3 }, null);
        return {
          images: [image("pattern", 1), image("texture", 2)],
          failures: [],
          skipped: [],
          flatImage: flat(),
        };
      },
    });

    expect(await runner.runOnce()).toEqual({ ran: true, runId: "run-1", status: "succeeded" });
    // 2 条素材（运行 × 2 个类别）一次入库，各带类别与四方连续判定。
    expect(parts.saved).toHaveLength(1);
    expect(parts.saved[0]).toHaveLength(2);
    expect(parts.saved[0]?.map((asset) => asset.category).sort()).toEqual(["pattern", "texture"]);
    expect(parts.saved[0]?.[0]).toMatchObject({ seamScore: 1.5, seamPass: true });
    expect(parts.store.updateRunProgress).toHaveBeenCalledWith("run-1", { done: 2, total: 3 }, null);
    expect(parts.finished).toEqual([{ status: "succeeded", error: null }]);
    // 每条素材都写一条 succeeded 条目，并指回它的素材 id。
    expect(parts.items[0]?.map((item) => item.status)).toEqual(["succeeded", "succeeded"]);
    expect(parts.items[0]?.map((item) => item.libraryAssetId)).toEqual([
      "library-1",
      "library-2",
    ]);
    expect(parts.items[0]?.[0]).toMatchObject({ seamScore: 1.5, seamPass: true });
  });

  it("AC-14-3.3 融合的平面图先落盘，再把 storage_key 记到运行上", async () => {
    const parts = harness(run());
    const runner = makeRunner(parts, {
      run: async () => ({
        images: [image("pattern", 1)],
        failures: [],
        skipped: [],
        flatImage: flat(),
      }),
    });

    await runner.runOnce();
    // 平面图与素材走同一个文件端口，只是不进素材库。
    expect(parts.writtenFlatMime).toEqual(["image/png"]);
    expect(parts.flatKeys).toEqual(["library-assets/run-1/flat.png"]);
    expect(parts.finished).toEqual([{ status: "succeeded", error: null }]);
  });

  it("平面图落盘失败：运行记 failed，不写任何素材（没有平面图就没有第二段）", async () => {
    const parts = harness(run());
    vi.mocked(parts.files.writeFlat).mockRejectedValue(new Error("磁盘满了"));
    const runner = makeRunner(parts, {
      run: async () => ({
        images: [image("pattern", 1)],
        failures: [],
        skipped: [],
        flatImage: flat(),
      }),
    });

    expect(await runner.runOnce()).toEqual({ ran: true, runId: "run-1", status: "failed" });
    expect(parts.saved).toHaveLength(0);
    expect(parts.flatKeys).toEqual([]);
    const error = parts.finished[0]?.error as { code: string; message: string };
    expect(error.code).toBe(EXTRACTION_ERROR_CODES.jobFailed);
    expect(error.message).toContain("平面图没有落盘");
  });

  it("AC-14-4.1 AC-14-4.2 融合失败：运行记 failed + FUSION_FAILED，不写素材也不记平面图", async () => {
    const parts = harness(run());
    const runner = makeRunner(parts, {
      run: async () => {
        const { StageError } = await import("@/lib/job-failure");
        throw new StageError(EXTRACTION_ERROR_CODES.fusionFailed, "融合读图失败：图片理解网关返回 500");
      },
    });

    expect(await runner.runOnce()).toEqual({ ran: true, runId: "run-1", status: "failed" });
    const error = parts.finished[0]?.error as { code: string; message: string };
    expect(error.code).toBe(EXTRACTION_ERROR_CODES.fusionFailed);
    expect(error.message).toContain("融合读图失败");
    // 关键断言：没有素材入库、没有平面图、没有条目 —— 失败不留半成品。
    expect(parts.saved).toHaveLength(0);
    expect(parts.items).toHaveLength(0);
    expect(parts.flatKeys).toEqual([]);
    expect(parts.writtenFlatMime).toEqual([]);
  });

  it("一项失败：其余照常入库，运行记 partial 并逐项点名失败原因（AC-LIB-2）", async () => {
    const parts = harness(run());
    const runner = makeRunner(parts, {
      run: async () => ({
        images: [image("pattern", 1)],
        failures: [
          {
            category: "texture",
            code: "UPSTREAM_REJECTED",
            message: "纹理太小",
          },
        ],
        skipped: [],
        flatImage: flat(),
      }),
    });

    expect(await runner.runOnce()).toEqual({ ran: true, runId: "run-1", status: "partial" });
    expect(parts.saved[0]).toHaveLength(1);
    const finished = parts.finished[0];
    expect(finished?.status).toBe("partial");
    const error = finished?.error as { code: string; message: string; failures: unknown[] };
    expect(error.code).toBe(EXTRACTION_ERROR_CODES.partial);
    expect(error.message).toContain("texture");
    expect(error.message).toContain("已保留 1/2 条素材");
    expect(error.failures).toHaveLength(1);
    // 失败项也写成条目，带上可读原因。
    const failed = parts.items[0]?.find((item) => item.status === "failed");
    expect(failed).toMatchObject({ category: "texture" });
    expect(failed?.error?.message).toBe("纹理太小");
  });

  it("全部失败：不写任何素材，运行记 failed 并说明没有入库", async () => {
    const parts = harness(run());
    const runner = makeRunner(parts, {
      run: async () => ({
        images: [],
        failures: [
          { category: "pattern", code: "UPSTREAM_AUTH", message: "密钥不可用" },
          { category: "texture", code: "UPSTREAM_AUTH", message: "密钥不可用" },
        ],
        skipped: [],
        flatImage: flat(),
      }),
    });

    expect(await runner.runOnce()).toEqual({ ran: true, runId: "run-1", status: "failed" });
    expect(parts.saved).toHaveLength(0);
    const error = parts.finished[0]?.error as { code: string; message: string; failures: unknown[] };
    expect(error.code).toBe("UPSTREAM_AUTH");
    expect(error.message).toContain("没有素材入库");
    expect(error.failures).toHaveLength(2);
  });

  it("全部条目判定为不存在：运行记 empty，不写素材，条目保存模型原话（AC-LIB-12）", async () => {
    const parts = harness(run());
    const runner = makeRunner(parts, {
      run: async () => ({
        images: [],
        failures: [],
        skipped: [
          { category: "pattern", reason: "不存在：画面里没有图案" },
          { category: "texture", reason: "不存在：画面里没有可平铺纹理" },
        ],
        flatImage: flat(),
      }),
    });

    expect(await runner.runOnce()).toEqual({ ran: true, runId: "run-1", status: "empty" });
    expect(parts.saved).toHaveLength(0);
    // 不是失败：没有 error，界面显示「未发现可提取内容」。
    expect(parts.finished).toEqual([{ status: "empty", error: null }]);
    expect(parts.items[0]?.map((item) => item.status)).toEqual(["skipped", "skipped"]);
    expect(parts.items[0]?.[0]?.skipReason).toBe("不存在：画面里没有图案");
    expect(parts.items[0]?.[0]?.libraryAssetId).toBeNull();
  });

  it("处理器抛错：运行记 failed，错误码取自处理器", async () => {
    const parts = harness(run());
    const runner = makeRunner(parts, {
      run: async () => {
        throw new Error("上游连不上");
      },
    });

    expect(await runner.runOnce()).toEqual({ ran: true, runId: "run-1", status: "failed" });
    expect(parts.finished[0]?.status).toBe("failed");
    expect((parts.finished[0]?.error as { code: string }).code).toBe(
      EXTRACTION_ERROR_CODES.jobFailed,
    );
  });

  it("读不到资源夹：错误码是 COLLECTION_MISSING，不再调处理器", async () => {
    const parts = harness(run());
    const handler = { run: vi.fn() };
    const runner = createExtractionRunner({
      store: parts.store,
      files: parts.files,
      handler,
      loadCollection: async () => {
        const { AppError } = await import("@/lib/errors");
        throw AppError.notFound("资源夹不存在");
      },
      loadSourceImage: async () => ({ bytes: Buffer.from(""), mimeType: "image/png" }),
      loadAgent: async () => AGENT,
    });

    await runner.runOnce();
    expect(handler.run).not.toHaveBeenCalled();
    expect((parts.finished[0]?.error as { code: string }).code).toBe(
      EXTRACTION_ERROR_CODES.collectionMissing,
    );
  });

  it("启动清理把残留 running 记为失败", async () => {
    const parts = harness(null);
    vi.mocked(parts.store.failRunningRuns).mockResolvedValue(2);
    const runner = makeRunner(parts, { run: vi.fn() });

    expect(await runner.recover()).toBe(2);
    const [record] = vi.mocked(parts.store.failRunningRuns).mock.calls[0] ?? [];
    expect(record?.code).toBe(EXTRACTION_ERROR_CODES.serverRestarted);
  });

  it("每次运行只写一次终态", async () => {
    const parts = harness(run());
    const runner = makeRunner(parts, {
      run: async () => ({
        images: [image("pattern", 1)],
        failures: [{ category: "texture", code: "X", message: "y" }],
        skipped: [],
        flatImage: flat(),
      }),
    });

    await runner.runOnce();
    expect(parts.finished).toHaveLength(1);
    expect(parts.finished[0]?.status).toBe("partial");
  });

  it("重跑顶掉旧产物时，旧产物的文件一起删掉（AC-UX-3）", async () => {
    const parts = harness(run(), {
      replacedStorageKeys: ["library-assets/old-run/0.png", "library-assets/old-run/1.png"],
    });
    const runner = makeRunner(parts, {
      run: async () => ({
        images: [image("pattern", 1)],
        failures: [],
        skipped: [],
        flatImage: flat(),
      }),
    });

    expect(await runner.runOnce()).toEqual({ ran: true, runId: "run-1", status: "succeeded" });
    expect(parts.discarded).toEqual([
      ["library-assets/old-run/0.png", "library-assets/old-run/1.png"],
    ]);
  });

  it("没有旧产物被顶掉时不删任何文件", async () => {
    const parts = harness(run());
    const runner = makeRunner(parts, {
      run: async () => ({
        images: [image("pattern", 1)],
        failures: [],
        skipped: [],
        flatImage: flat(),
      }),
    });

    await runner.runOnce();
    expect(parts.files.discard).not.toHaveBeenCalled();
  });

  it("写库失败不得把运行说成成功", async () => {
    const parts = harness(run());
    vi.mocked(parts.store.saveAssets).mockRejectedValue(new Error("数据库断了"));
    const runner = makeRunner(parts, {
      run: async () => ({
        images: [image("pattern", 1)],
        failures: [],
        skipped: [],
        flatImage: flat(),
      }),
    });

    expect(await runner.runOnce()).toEqual({ ran: true, runId: "run-1", status: "failed" });
  });
});
