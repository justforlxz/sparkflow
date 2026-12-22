import { describe, expect, it } from "vitest";
import { buildResultCards, type ResultCardsInput } from "./results";
import type { ExtractionRunView, LibraryAssetView, LibraryView, SkippedItemView } from "./view";

/** 一张素材的最小视图：只需要结果卡片用到的字段，其余给固定值。 */
function asset(
  overrides: Partial<LibraryAssetView> & { extractionRunId: string; category: string },
): LibraryAssetView {
  return {
    id: `lib-${overrides.extractionRunId}-${overrides.category}`,
    collectionId: "c1",
    categoryLabel: overrides.category,
    fileName: `${overrides.category}.png`,
    mimeType: "image/png",
    width: 1536,
    height: 1024,
    url: "/api/files/library/x",
    thumbnailUrl: "/api/files/library/x?w=400",
    watermarkRemoved: true,
    watermarkNote: null,
    seamScore: 1.2,
    seamPass: true,
    createdAt: "2026-11-24T10:00:00.000Z",
    ...overrides,
  };
}

function skipped(
  overrides: Partial<SkippedItemView> & { extractionRunId: string; category: string },
): SkippedItemView {
  return {
    id: `skip-${overrides.extractionRunId}-${overrides.category}`,
    categoryLabel: overrides.category,
    reason: "不存在",
    createdAt: "2026-11-24T10:00:00.000Z",
    ...overrides,
  };
}

function library(items: LibraryAssetView[], skippedItems: SkippedItemView[] = []): LibraryView {
  const groups = new Map<string, { items: LibraryAssetView[]; skipped: SkippedItemView[] }>();
  for (const item of items) {
    const group = groups.get(item.category) ?? { items: [], skipped: [] };
    group.items.push(item);
    groups.set(item.category, group);
  }
  for (const item of skippedItems) {
    const group = groups.get(item.category) ?? { items: [], skipped: [] };
    group.skipped.push(item);
    groups.set(item.category, group);
  }
  return {
    groups: [...groups.entries()].map(([category, group]) => ({ category, label: category, ...group })),
    total: items.length,
  };
}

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
    createdAt: "2026-11-24T10:00:00.000Z",
    finishedAt: "2026-11-24T10:00:10.000Z",
    ...overrides,
  };
}

const SOURCES = [
  { id: "a1", fileName: "a1.png", thumbnailUrl: "/a1?w=400" },
  { id: "a2", fileName: "a2.png", thumbnailUrl: "/a2?w=400" },
];

function build(input: Partial<ResultCardsInput>): ReturnType<typeof buildResultCards> {
  return buildResultCards({
    sourceAssets: SOURCES,
    library: { groups: [], total: 0 },
    runs: [],
    ...input,
  });
}

describe("buildResultCards", () => {
  it("没有运行就没有卡片", () => {
    expect(build({})).toEqual([]);
  });

  it("一次运行一张卡，两类产出都是 idle，完成数 0/2", () => {
    const cards = build({ runs: [run({ id: "run-1" })] });

    expect(cards).toHaveLength(1);
    expect(cards[0]?.runId).toBe("run-1");
    expect(cards[0]?.cells.map((cell) => cell.category)).toEqual(["pattern", "texture"]);
    expect(cards[0]?.cells.every((cell) => cell.state === "idle")).toBe(true);
    expect(cards[0]).toMatchObject({ done: 0, total: 2 });
    // 卡头的原图缩略图来自资源夹，不在结果卡里另存一份。
    expect(cards[0]?.sourceAssets.map((source) => source.fileName)).toEqual(["a1.png", "a2.png"]);
  });

  it("完成的格子带上产物地址与四方连续判定，完成数按格计", () => {
    const cards = build({
      runs: [run({ id: "run-1" })],
      library: library([
        asset({ extractionRunId: "run-1", category: "pattern" }),
        asset({ extractionRunId: "run-1", category: "texture" }),
      ]),
    });

    expect(cards[0]?.done).toBe(2);
    expect(cards[0]?.cells[0]?.state).toBe("done");
    expect(cards[0]?.cells[0]?.asset).toMatchObject({
      id: "lib-run-1-pattern",
      seamScore: 1.2,
      seamPass: true,
    });
    expect(cards[0]?.cells[0]?.reason).toBeNull();
  });

  it("判定为不存在的格子显示模型原话，不算完成", () => {
    const cards = build({
      runs: [run({ id: "run-1" })],
      library: library(
        [],
        [skipped({ extractionRunId: "run-1", category: "texture", reason: "没有纹理" })],
      ),
    });

    expect(cards[0]?.cells[1]).toMatchObject({
      state: "absent",
      reason: "没有纹理",
      asset: null,
      retry: null,
    });
    expect(cards[0]?.done).toBe(0);
  });

  it("失败的格子带原因与单格重试参数（沿用那次运行的原图）", () => {
    const cards = build({
      runs: [
        run({
          id: "run-1",
          error: {
            code: "EXTRACTION_PARTIAL",
            message: "已保留 1/2 条素材",
            at: "2026-11-24T10:00:10.000Z",
            failures: [
              {
                category: "texture",
                categoryLabel: "纹理",
                code: "UPSTREAM_FAILED",
                message: "上游拒绝了这张图",
              },
            ],
          },
        }),
      ],
    });

    expect(cards[0]?.cells[1]).toMatchObject({
      state: "failed",
      reason: "上游拒绝了这张图",
      retry: { runId: "run-1", sourceAssetIds: ["a1", "a2"], category: "texture" },
    });
  });

  it("运行指出当前正在处理的类别：只有那一格是 pending，同运行其余格子是 waiting（AC-PROG-1）", () => {
    const cards = build({
      runs: [
        run({
          id: "run-1",
          status: "running",
          progress: { done: 0, total: 3 },
          currentCategory: "pattern",
          finishedAt: null,
        }),
      ],
    });

    expect(cards[0]?.cells.map((cell) => cell.state)).toEqual(["pending", "waiting"]);
    // 排队中的格子同样不带上一次尝试的产物与原因。
    expect(cards[0]?.cells[1]).toMatchObject({ asset: null, reason: null, retry: null });
  });

  it("当前类别随进度前移，「处理中」换到下一格（AC-PROG-2）", () => {
    const states = (currentCategory: string, done: number) =>
      build({
        runs: [
          run({
            id: "run-1",
            status: "running",
            progress: { done, total: 3 },
            currentCategory,
            finishedAt: null,
          }),
        ],
      })[0]?.cells.map((cell) => cell.state);

    expect(states("pattern", 0)).toEqual(["pending", "waiting"]);
    expect(states("texture", 1)).toEqual(["waiting", "pending"]);
  });

  it("排队中（worker 还没认领）的运行没有当前类别，它覆盖的格子都还是 waiting", () => {
    const cards = build({
      runs: [
        run({
          id: "run-queued",
          status: "queued",
          progress: { done: 0, total: 3 },
          currentCategory: null,
          finishedAt: null,
        }),
      ],
    });

    expect(cards[0]?.cells.map((cell) => cell.state)).toEqual(["waiting", "waiting"]);
  });

  it("运行结束后不再有 pending / waiting（AC-PROG-5）", () => {
    const cards = build({
      runs: [run({ id: "run-1", status: "succeeded" })],
      library: library([
        asset({ extractionRunId: "run-1", category: "pattern" }),
        asset({ extractionRunId: "run-1", category: "texture" }),
      ]),
    });

    expect(cards[0]?.cells.map((cell) => cell.state)).toEqual(["done", "done"]);
  });

  it("同一个格子有多次尝试时取最近一次（重试成功覆盖上一次失败）", () => {
    const cards = build({
      runs: [
        run({
          id: "run-old",
          finishedAt: "2026-11-24T10:00:10.000Z",
          error: {
            code: "EXTRACTION_PARTIAL",
            message: "已保留 0/1 条素材",
            at: "2026-11-24T10:00:10.000Z",
            failures: [
              {
                category: "texture",
                categoryLabel: "纹理",
                code: "UPSTREAM_FAILED",
                message: "上一次失败",
              },
            ],
          },
        }),
      ],
      library: library([
        asset({
          extractionRunId: "run-old",
          category: "texture",
          createdAt: "2026-11-24T11:00:00.000Z",
        }),
      ]),
    });

    expect(cards[0]?.cells[1]?.state).toBe("done");
    expect(cards[0]?.cells[1]?.reason).toBeNull();
  });

  it("每次运行一张卡，卡头的原图只取这次运行用到的", () => {
    const cards = build({
      runs: [run({ id: "run-a2", sourceAssetIds: ["a2"] }), run({ id: "run-a1", sourceAssetIds: ["a1"] })],
    });

    expect(cards.map((card) => card.runId)).toEqual(["run-a2", "run-a1"]);
    expect(cards[0]?.sourceAssets.map((source) => source.id)).toEqual(["a2"]);
    expect(cards[1]?.sourceAssets.map((source) => source.id)).toEqual(["a1"]);
  });
});
