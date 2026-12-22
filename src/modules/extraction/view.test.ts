import { describe, expect, it } from "vitest";
import type { ExtractionItemRecord, ExtractionRunRecord, LibraryAssetRecord } from "./types";
import { toExtractionRunView, toLibraryView } from "./view";

function asset(id: string, category: string, createdAt: string): LibraryAssetRecord {
  return {
    id,
    collectionId: "collection-1",
    extractionRunId: "run-1",
    category,
    storageKey: `library-assets/run-1/${id}.png`,
    fileName: `${id}.png`,
    mimeType: "image/png",
    width: 1536,
    height: 1024,
    sortOrder: 1,
    watermarkRemoved: true,
    watermarkNote: null,
    seamScore: 1.5,
    seamPass: true,
    createdAt: new Date(createdAt),
  };
}

function skippedItem(id: string, category: string, reason: string): ExtractionItemRecord {
  return {
    id,
    extractionRunId: "run-1",
    category,
    status: "skipped",
    libraryAssetId: null,
    skipReason: reason,
    error: null,
    seamScore: null,
    seamPass: null,
    createdAt: new Date("2026-11-21T00:00:00Z"),
  };
}

describe("素材库分组视图（ADR 0014 第 2 节：按类别分组）", () => {
  it("分组顺序取登记表顺序，空组不返回", () => {
    const view = toLibraryView(
      [asset("a", "texture", "2026-11-21T03:00:00Z"), asset("b", "pattern", "2026-11-21T02:00:00Z")],
      [],
    );

    expect(view.groups.map((group) => group.category)).toEqual(["pattern", "texture"]);
    expect(view.groups.map((group) => group.label)).toEqual(["图案", "纹理"]);
    expect(view.total).toBe(2);
  });

  it("组内保持查询结果的顺序（生成时间倒序）", () => {
    const view = toLibraryView(
      [
        asset("new", "pattern", "2026-11-21T03:00:00Z"),
        asset("old", "pattern", "2026-11-21T01:00:00Z"),
      ],
      [],
    );
    expect(view.groups[0]?.items.map((item) => item.id)).toEqual(["new", "old"]);
  });

  it("每条素材都可渲染地址、实际尺寸与四方连续判定（AC-LIB-13、AC-14-7.6）", () => {
    const view = toLibraryView([asset("a", "pattern", "2026-11-21T01:00:00Z")], []);
    const item = view.groups[0]?.items[0];
    expect(item?.url).toBe("/api/files/library/a");
    expect(item?.thumbnailUrl).toBe("/api/files/library/a?w=400");
    // 界面按实际尺寸展示，不假设固定比例（MUST 2d）。
    expect(item?.width).toBe(1536);
    expect(item?.height).toBe(1024);
    expect(item?.seamScore).toBe(1.5);
    expect(item?.seamPass).toBe(true);
  });

  it("判定为不存在的条目挂在对应组里，带模型原话（AC-LIB-11）", () => {
    const view = toLibraryView(
      [asset("a", "pattern", "2026-11-21T01:00:00Z")],
      [skippedItem("skip-1", "texture", "不存在：画面里没有可平铺纹理")],
    );

    const texture = view.groups.find((group) => group.category === "texture");
    expect(texture?.items).toEqual([]);
    expect(texture?.skipped).toHaveLength(1);
    expect(texture?.skipped[0]).toMatchObject({
      categoryLabel: "纹理",
      reason: "不存在：画面里没有可平铺纹理",
      extractionRunId: "run-1",
    });
    // 跳过的条目不是素材：不计入 total。
    expect(view.total).toBe(1);
  });

  it("只有判定为不存在的组也要返回（AC-LIB-12：用户要看得到为什么没提取到）", () => {
    const view = toLibraryView([], [skippedItem("skip-1", "texture", "不存在：画面里没有可平铺纹理")]);
    expect(view.total).toBe(0);
    expect(view.groups.map((group) => group.category)).toEqual(["texture"]);
  });
});

describe("提取运行视图", () => {
  it("进度原样给出：total 是 1（融合）+ 类别数（AC-14-5.4）", () => {
    const run: ExtractionRunRecord = {
      id: "run-1",
      collectionId: "collection-1",
      status: "running",
      categories: ["pattern", "texture"],
      sourceAssetIds: ["asset-1", "asset-2"],
      flatImageKey: null,
      progress: { done: 2, total: 3 },
      error: null,
      extraPrompt: null,
      currentCategory: "texture",
      createdAt: new Date("2026-11-21T00:00:00Z"),
      finishedAt: null,
    };

    const view = toExtractionRunView(run);
    expect(view.progress).toEqual({ done: 2, total: 3 });
    expect(view.categoryLabels).toEqual(["图案", "纹理"]);
    expect(view.statusLabel).toBe("提取中");
    expect(view.currentCategory).toBe("texture");
  });

  it("`empty` 终态读作「未发现可提取内容」，不是失败（AC-LIB-12）", () => {
    const run: ExtractionRunRecord = {
      id: "run-1",
      collectionId: "collection-1",
      status: "empty",
      categories: ["pattern"],
      sourceAssetIds: ["asset-1"],
      flatImageKey: null,
      progress: null,
      error: null,
      extraPrompt: null,
      currentCategory: null,
      createdAt: new Date("2026-11-21T00:00:00Z"),
      finishedAt: new Date("2026-11-21T00:01:00Z"),
    };

    const view = toExtractionRunView(run);
    expect(view.statusLabel).toBe("未发现可提取内容");
    expect(view.error).toBeNull();
  });

  it("部分失败的逐项原因带中文类别名", () => {
    const run: ExtractionRunRecord = {
      id: "run-1",
      collectionId: "collection-1",
      status: "partial",
      categories: ["pattern"],
      sourceAssetIds: ["asset-1"],
      flatImageKey: null,
      progress: null,
      error: {
        code: "EXTRACTION_PARTIAL",
        message: "第 1 项失败",
        at: "2026-11-21T00:00:00Z",
        failures: [
          {
            category: "pattern",
            code: "UPSTREAM_REJECTED",
            message: "上游拒绝",
          },
        ],
      },
      extraPrompt: null,
      currentCategory: null,
      createdAt: new Date("2026-11-21T00:00:00Z"),
      finishedAt: new Date("2026-11-21T00:01:00Z"),
    };

    const view = toExtractionRunView(run);
    expect(view.error?.failures[0]?.categoryLabel).toBe("图案");
    expect(view.finishedAt).toBe("2026-11-21T00:01:00.000Z");
  });
});
