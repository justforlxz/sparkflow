import { describe, expect, it } from "vitest";
import { buildRecord, recordStatus } from "./record";
import type { ExtractionRunView, LibraryAssetView, LibraryView } from "./view";

/**
 * 提取记录的派生读法（AC-14-9.3、AC-14-10.2、AC-14-6.4）。
 *
 * 关键口径：记录详情按「同一批原图的全部运行」取每个类别最新的一次尝试 ——
 * 单类重新提取会新建一次运行，另一张卡的产物必须仍然指向原来那张图。
 */

function run(overrides: Partial<ExtractionRunView> & { id: string }): ExtractionRunView {
  return {
    collectionId: "c1",
    status: "succeeded",
    statusLabel: "已完成",
    categories: ["pattern", "texture"],
    categoryLabels: ["图案", "纹理"],
    sourceAssetIds: ["a1", "a2"],
    progress: null,
    error: null,
    extraPrompt: null,
    currentCategory: null,
    flatImageUrl: `/api/files/runs/${overrides.id}/flat`,
    createdAt: "2026-11-24T10:00:00.000Z",
    finishedAt: "2026-11-24T10:01:00.000Z",
    ...overrides,
  };
}

function asset(overrides: Partial<LibraryAssetView> & { id: string }): LibraryAssetView {
  return {
    collectionId: "c1",
    extractionRunId: "run-1",
    category: "pattern",
    categoryLabel: "图案",
    fileName: `${overrides.id}.png`,
    mimeType: "image/png",
    width: 512,
    height: 512,
    url: `/api/files/library/${overrides.id}`,
    thumbnailUrl: `/api/files/library/${overrides.id}?w=400`,
    watermarkRemoved: true,
    watermarkNote: null,
    seamScore: 1.2,
    seamPass: true,
    createdAt: "2026-11-24T10:01:00.000Z",
    ...overrides,
  };
}

function library(assets: LibraryAssetView[], skipped: LibraryView["groups"][number]["skipped"] = []): LibraryView {
  const groups = new Map<string, LibraryView["groups"][number]>();
  for (const item of assets) {
    const group = groups.get(item.category) ?? {
      category: item.category,
      label: item.categoryLabel,
      items: [],
      skipped: [],
    };
    group.items.push(item);
    groups.set(item.category, group);
  }
  for (const item of skipped) {
    const group = groups.get(item.category) ?? {
      category: item.category,
      label: item.categoryLabel,
      items: [],
      skipped: [],
    };
    group.skipped.push(item);
    groups.set(item.category, group);
  }
  return { groups: [...groups.values()], total: assets.length };
}

const sources = [
  { id: "a1", fileName: "a1.png", thumbnailUrl: "/api/files/assets/a1?w=400" },
  { id: "a2", fileName: "a2.png", thumbnailUrl: "/api/files/assets/a2?w=400" },
];

describe("AC-14-10.2 记录详情含来源与平面图", () => {
  it("来源照片按运行里的原图顺序给出，平面图取这次运行", () => {
    const record = buildRecord({
      run: run({ id: "run-1" }),
      runs: [run({ id: "run-1" })],
      library: library([asset({ id: "p1", category: "pattern" }), asset({ id: "t1", category: "texture" })]),
      sourceAssets: sources,
    });

    expect(record.sourceAssets.map((item) => item.id)).toEqual(["a1", "a2"]);
    expect(record.flatImageUrl).toBe("/api/files/runs/run-1/flat");
    expect(record.products.map((product) => product.state)).toEqual(["done", "done"]);
  });

  it("原图已解除关联时只显示还在夹里的那几张，不猜编号", () => {
    const record = buildRecord({
      run: run({ id: "run-1" }),
      runs: [run({ id: "run-1" })],
      library: library([]),
      sourceAssets: [sources[1]],
    });

    expect(record.sourceAssets.map((item) => item.id)).toEqual(["a2"]);
  });
});

describe("AC-14-9.3 单类重新提取只影响该类", () => {
  it("图案重跑后取新运行的图案、纹理仍是原来那张图（地址不变）", () => {
    const original = run({ id: "run-1" });
    const rerun = run({ id: "run-2", categories: ["pattern"], categoryLabels: ["图案"] });
    const texture = asset({ id: "t1", category: "texture", extractionRunId: "run-1" });
    const pattern = asset({ id: "p2", category: "pattern", extractionRunId: "run-2" });

    const record = buildRecord({
      run: rerun,
      runs: [rerun, original],
      library: library([texture, pattern]),
      sourceAssets: sources,
    });

    const patternProduct = record.products.find((product) => product.category === "pattern");
    const textureProduct = record.products.find((product) => product.category === "texture");
    expect(patternProduct?.asset?.url).toBe("/api/files/library/p2");
    expect(textureProduct?.asset?.url).toBe("/api/files/library/t1");
  });

  it("原图集合不同的运行不合并：另一次提取的产物不会串到这条记录里", () => {
    const original = run({ id: "run-1" });
    const other = run({ id: "run-2", sourceAssetIds: ["a1", "a3"] });

    const record = buildRecord({
      run: other,
      runs: [other, original],
      library: library([asset({ id: "p1", extractionRunId: "run-1" })]),
      sourceAssets: sources,
    });

    expect(record.products.every((product) => product.state !== "done")).toBe(true);
  });
});

describe("AC-14-6.4 记录行与详情一致", () => {
  it("有一类判定为不存在时，记录行写「跳过」而不是「均通过」", () => {
    const record = buildRecord({
      run: run({ id: "run-1" }),
      runs: [run({ id: "run-1" })],
      library: library(
        [asset({ id: "t1", category: "texture" })],
        [
          {
            id: "skip-1",
            extractionRunId: "run-1",
            category: "pattern",
            categoryLabel: "图案",
            reason: "这张平面图上没有印刷图案",
            createdAt: "2026-11-24T10:01:00.000Z",
          },
        ],
      ),
      sourceAssets: sources,
    });

    expect(recordStatus(record).key).toBe("skip");
    expect(recordStatus(record).label).toBe("图案跳过 · 纹理通过");
    expect(record.products.find((product) => product.category === "pattern")?.skippedReason).toBe(
      "这张平面图上没有印刷图案",
    );
  });

  it("纹理被判定为不存在时，文案点名纹理、图案写通过", () => {
    const record = buildRecord({
      run: run({ id: "run-1" }),
      runs: [run({ id: "run-1" })],
      library: library(
        [asset({ id: "p1", category: "pattern" })],
        [
          {
            id: "skip-1",
            extractionRunId: "run-1",
            category: "texture",
            categoryLabel: "纹理",
            reason: "这张平面图上没有重复的材质纹理",
            createdAt: "2026-11-24T10:01:00.000Z",
          },
        ],
      ),
      sourceAssets: sources,
    });

    expect(recordStatus(record).key).toBe("skip");
    expect(recordStatus(record).label).toBe("纹理跳过 · 图案通过");
  });

  it("两类都被判定为不存在时，文案写「两类都跳过」", () => {
    const record = buildRecord({
      run: run({ id: "run-1" }),
      runs: [run({ id: "run-1" })],
      library: library(
        [],
        [
          {
            id: "skip-1",
            extractionRunId: "run-1",
            category: "pattern",
            categoryLabel: "图案",
            reason: "没有印刷图案",
            createdAt: "2026-11-24T10:01:00.000Z",
          },
          {
            id: "skip-2",
            extractionRunId: "run-1",
            category: "texture",
            categoryLabel: "纹理",
            reason: "没有重复纹理",
            createdAt: "2026-11-24T10:01:00.000Z",
          },
        ],
      ),
      sourceAssets: sources,
    });

    expect(recordStatus(record).key).toBe("skip");
    expect(recordStatus(record).label).toBe("全部跳过");
  });

  it("两类都有产物时记录行写「均通过」", () => {
    const record = buildRecord({
      run: run({ id: "run-1" }),
      runs: [run({ id: "run-1" })],
      library: library([asset({ id: "p1", category: "pattern" }), asset({ id: "t1", category: "texture" })]),
      sourceAssets: sources,
    });
    expect(recordStatus(record).key).toBe("pass");
  });
});

describe("AC-14-8.2 四方连续结论必须进记录行", () => {
  it("有一张产物四方连续不通过时，记录行不允许写「均通过」", () => {
    const record = buildRecord({
      run: run({ id: "run-1" }),
      runs: [run({ id: "run-1" })],
      library: library([
        asset({ id: "p1", category: "pattern", seamScore: 12.3, seamPass: false }),
        asset({ id: "t1", category: "texture", seamScore: 1.1, seamPass: true }),
      ]),
      sourceAssets: sources,
    });

    const status = recordStatus(record);
    expect(status.key).toBe("seamFail");
    expect(status.label).toBe("图案四方连续不通过");
  });

  it("没有判定结果（seamPass = null）时也不当作通过", () => {
    const record = buildRecord({
      run: run({ id: "run-1" }),
      runs: [run({ id: "run-1" })],
      library: library([
        asset({ id: "p1", category: "pattern", seamScore: null, seamPass: null }),
        asset({ id: "t1", category: "texture", seamScore: 1.1, seamPass: true }),
      ]),
      sourceAssets: sources,
    });

    const status = recordStatus(record);
    expect(status.key).toBe("seamUnknown");
    expect(status.label).toBe("图案四方连续未判定");
  });

  it("全部通过才写「四方连续均通过」", () => {
    const record = buildRecord({
      run: run({ id: "run-1" }),
      runs: [run({ id: "run-1" })],
      library: library([
        asset({ id: "p1", category: "pattern", seamPass: true }),
        asset({ id: "t1", category: "texture", seamPass: true }),
      ]),
      sourceAssets: sources,
    });

    expect(recordStatus(record).key).toBe("pass");
    expect(recordStatus(record).label).toBe("四方连续均通过");
  });
});

describe("AC-LIB-2 出图失败时不给假成功", () => {
  it("失败的那一类写明可读原因，另一类正常显示产物", () => {
    const failedRun = run({
      id: "run-2",
      status: "partial",
      error: {
        code: "EXTRACTION_PARTIAL",
        message: "已保留 1/2 条素材",
        at: "2026-11-24T10:01:00.000Z",
        failures: [
          { category: "pattern", categoryLabel: "图案", code: "IMAGE_REJECTED", message: "上游返回 500" },
        ],
      },
    });

    const record = buildRecord({
      run: failedRun,
      runs: [failedRun],
      library: library([asset({ id: "t1", category: "texture", extractionRunId: "run-2" })]),
      sourceAssets: sources,
    });

    const pattern = record.products.find((product) => product.category === "pattern");
    expect(pattern?.state).toBe("failed");
    expect(pattern?.failureReason).toBe("上游返回 500");
    expect(recordStatus(record).key).toBe("failed");
  });
});

describe("运行中的记录", () => {
  it("正在处理的类别显示「处理中」，同运行其余类别显示「等待中」", () => {
    const record = buildRecord({
      run: run({ id: "run-1", status: "running", currentCategory: "pattern", finishedAt: null }),
      runs: [run({ id: "run-1", status: "running", currentCategory: "pattern", finishedAt: null })],
      library: library([]),
      sourceAssets: sources,
    });

    expect(record.products.map((product) => product.state)).toEqual(["pending", "waiting"]);
    expect(recordStatus(record).key).toBe("pending");
  });
});
