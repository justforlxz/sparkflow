/**
 * 「处理结果」按提取运行分组（ADR 0014 第 2 节、AC-14-5.5）：
 * 一次提取一张卡，卡内并排两类产出（图案 / 纹理）。
 *
 * 每一格（运行 × 类别）显示**最近一次尝试**的结果：
 *
 * - `done`：入库的素材（library asset），可以点开看大图；
 * - `absent`：视觉判定为不存在（skipped），显示模型原话；
 * - `failed`：判定存在但生图失败，显示可读原因并能单独重试这一格；
 * - `pending`：运行正在处理这一格（首次提取与单格重试都是这个状态）；
 * - `waiting`：同一次运行还没轮到这一格；
 * - `idle`：这一格还没有尝试过。
 *
 * 纯函数，单测在 `results.test.ts`。界面只消费结果，不自己判断状态与拼文案
 * （AGENTS.md 硬性规则 1）。
 */
import { EXTRACTION_CATEGORIES } from "./categories";
import { extractionItemKey } from "./item-key";
import type { ExtractionRunView, LibraryView } from "./view";

/** 卡片需要的原图信息：资源夹视图里的原图就满足这个形状，界面直接传进来。 */
export interface ResultSourceAsset {
  id: string;
  fileName: string;
  thumbnailUrl: string;
}

export interface ResultCellAsset {
  id: string;
  fileName: string;
  url: string;
  thumbnailUrl: string;
  /** 是否已经去掉上游水印（MKACG-1004）：false 时格子角上标「含水印」。 */
  watermarkRemoved: boolean;
  /** 没去水印的原因（可空），作为角标的提示文字。 */
  watermarkNote: string | null;
  /** 四方连续判定：接缝落差比值（ADR 0014 第 2 节）。没判定时为 null。 */
  seamScore: number | null;
  /** 四方连续判定：是否可平铺。没判定时为 null。 */
  seamPass: boolean | null;
}

/**
 * 失败格的重试参数：只重跑这一格（这一次运行用到的原图 × 这一个类别），
 * 重试只重跑失败的部分（ADR 0005）。
 */
export interface ResultCellRetry {
  /** 这次失败所属的运行：界面据此把「重试中」标回原来那一格。 */
  runId: string;
  sourceAssetIds: string[];
  category: string;
}

/**
 * 一格的状态：
 * - `pending`：这一格正在被处理（运行指向它，`ExtractionRunView.currentCategory`）；
 * - `waiting`：同一次运行还没轮到它；
 * - `idle`：没有任何运行覆盖过这一格。
 */
export type ResultCellState = "idle" | "pending" | "waiting" | "done" | "absent" | "failed";

export interface ResultCellView {
  category: string;
  label: string;
  state: ResultCellState;
  /** `done` 时有值：可点开大图的产物。 */
  asset: ResultCellAsset | null;
  /** `absent` 时是模型原话，`failed` 时是失败原因；其余状态为 null。 */
  reason: string | null;
  /** `failed` 时有值；界面据此只重跑这一格。 */
  retry: ResultCellRetry | null;
}

export interface ResultCardView {
  /** 这次提取的运行 id：卡片与格子的稳定键。 */
  runId: string;
  /** 本次运行用到的原图（按资源夹里的顺序）：卡头的缩略图。 */
  sourceAssets: ResultSourceAsset[];
  cells: ResultCellView[];
  /** 已完成的格数（卡片右上角 `1/2` 的分子）。 */
  done: number;
  /** 格数（等于两类产出的数量）。 */
  total: number;
}

export interface ResultCardsInput {
  /** 资源夹里的全部原图：按 id 找缩略图，找不到就不显示（原图已解除关联）。 */
  sourceAssets: readonly ResultSourceAsset[];
  library: LibraryView;
  runs: readonly ExtractionRunView[];
  /** 类别登记表；默认两类（`pattern` / `texture`）。 */
  categories?: readonly { value: string; label: string }[];
}

interface Attempt {
  /** 尝试时间（毫秒），用来判断哪一次是「最近一次」。 */
  at: number;
  state: Exclude<ResultCellState, "idle" | "pending" | "waiting">;
  asset: ResultCellAsset | null;
  reason: string | null;
  retry: ResultCellRetry | null;
}

/**
 * 一次尝试的时间点：素材与跳过条目用各自的 `createdAt`；失败项没有自己的时间，
 * 用整条运行的结束时间（失败是运行结束时统一记录的）。
 */
function runAttemptTime(run: ExtractionRunView): number {
  return Date.parse(run.finishedAt ?? run.createdAt);
}

function isActive(run: ExtractionRunView): boolean {
  return run.status === "queued" || run.status === "running";
}

/** 收集所有尝试，按 (运行, 类别) 取最近一次；同一时间点先出现的那条优先。 */
function collectAttempts(input: ResultCardsInput): Map<string, Attempt> {
  const attempts = new Map<string, Attempt>();

  function record(key: string, attempt: Attempt): void {
    const current = attempts.get(key);
    if (current && current.at > attempt.at) return;
    attempts.set(key, attempt);
  }

  const runSourceAssetIds = new Map(input.runs.map((run) => [run.id, run.sourceAssetIds]));

  for (const group of input.library.groups) {
    for (const asset of group.items) {
      record(extractionItemKey(asset.extractionRunId, asset.category), {
        at: Date.parse(asset.createdAt),
        state: "done",
        asset: {
          id: asset.id,
          fileName: asset.fileName,
          url: asset.url,
          thumbnailUrl: asset.thumbnailUrl,
          watermarkRemoved: asset.watermarkRemoved,
          watermarkNote: asset.watermarkNote,
          seamScore: asset.seamScore,
          seamPass: asset.seamPass,
        },
        reason: null,
        retry: null,
      });
    }
    for (const item of group.skipped) {
      record(extractionItemKey(item.extractionRunId, item.category), {
        at: Date.parse(item.createdAt),
        state: "absent",
        asset: null,
        reason: item.reason,
        retry: null,
      });
    }
  }

  for (const run of input.runs) {
    for (const failure of run.error?.failures ?? []) {
      record(extractionItemKey(run.id, failure.category), {
        at: runAttemptTime(run),
        state: "failed",
        asset: null,
        reason: failure.message,
        retry: {
          runId: run.id,
          sourceAssetIds: runSourceAssetIds.get(run.id) ?? [],
          category: failure.category,
        },
      });
    }
  }

  return attempts;
}

/**
 * 按运行分组的结果卡片：运行顺序沿用查询结果（按创建时间倒序），
 * 每张卡固定两类产出，顺序取类别登记表（图案 / 纹理）。
 */
export function buildResultCards(input: ResultCardsInput): ResultCardView[] {
  const categories = input.categories ?? EXTRACTION_CATEGORIES;
  const attempts = collectAttempts(input);
  const thumbnails = new Map(input.sourceAssets.map((asset) => [asset.id, asset]));

  return input.runs.map((run) => {
    const active = isActive(run);
    const cells = categories.map((category): ResultCellView => {
      const key = extractionItemKey(run.id, category.value);
      const attempt = attempts.get(key);
      const base = { category: category.value, label: category.label };

      // 运行还没给这一格结论：正在处理的那一格显示「处理中」，同运行其余格子显示「等待中」。
      if (active) {
        return {
          ...base,
          state: run.currentCategory === category.value ? "pending" : "waiting",
          asset: null,
          reason: null,
          retry: null,
        };
      }
      if (!attempt) {
        return { ...base, state: "idle", asset: null, reason: null, retry: null };
      }
      return {
        ...base,
        state: attempt.state,
        asset: attempt.asset,
        reason: attempt.reason,
        retry: attempt.retry,
      };
    });

    return {
      runId: run.id,
      sourceAssets: run.sourceAssetIds
        .map((assetId) => thumbnails.get(assetId))
        .filter((asset): asset is ResultSourceAsset => asset !== undefined),
      cells,
      done: cells.filter((cell) => cell.state === "done").length,
      total: cells.length,
    };
  });
}
