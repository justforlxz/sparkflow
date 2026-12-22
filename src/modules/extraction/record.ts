/**
 * 提取记录（回看）的派生读法（AC-14-10、AC-14-9.3）。
 *
 * 一条记录 = 一次「融合 + 派生」。单类重新提取会新建一次运行（ADR 0014 第 2 节：
 * 重跑只重跑目标类别），因此记录详情按「同一批原图的全部运行」取**每个类别最新的一次尝试**：
 * 点图案卡「重新提取」后，纹理卡仍然显示原来那张图，地址不变。
 *
 * 纯函数，单测在 `record.test.ts`。界面只消费结果，不自己判断状态与拼文案
 * （AGENTS.md 硬性规则 1）。
 */
import { EXTRACTION_CATEGORIES } from "./categories";
import { EXTRACTION_UI_COPY } from "./ui";
import type { ExtractionRunView, LibraryAssetView, LibraryView } from "./view";

/** 记录详情里用到的一张原图（资源夹视图里的原图就满足这个形状）。 */
export interface RecordSourceAsset {
  id: string;
  fileName: string;
  thumbnailUrl: string;
}

export type RecordProductState = "done" | "absent" | "failed" | "pending" | "waiting" | "idle";

export interface RecordProduct {
  category: string;
  label: string;
  state: RecordProductState;
  /** `done` 时有值：可预览、可下载的产物。 */
  asset: LibraryAssetView | null;
  /** `absent` 时是视觉模型的原话（判定依据）。 */
  skippedReason: string | null;
  /** `failed` 时是图生图失败的可读原因。 */
  failureReason: string | null;
}

export interface ExtractionRecordView {
  runId: string;
  /** 融合产出的平面图地址；融合还没完成或失败时为 null。 */
  flatImageUrl: string | null;
  /** 本次运行用到的原图（按资源夹里的顺序）。 */
  sourceAssets: RecordSourceAsset[];
  products: RecordProduct[];
  /** 记录时间（ISO）。 */
  createdAt: string;
  /** 这次运行是否还在跑。 */
  active: boolean;
}

export interface BuildRecordInput {
  run: ExtractionRunView;
  /** 本夹全部运行：用于把「同一批原图的单类重跑」合并成同一条记录。 */
  runs: readonly ExtractionRunView[];
  library: LibraryView;
  sourceAssets: readonly RecordSourceAsset[];
  categories?: readonly { value: string; label: string }[];
}

function isActive(run: ExtractionRunView): boolean {
  return run.status === "queued" || run.status === "running";
}

/** 同一批原图的判定：集合相同即视为同一条记录的多次运行（与顺序无关）。 */
function sameSources(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((value, index) => value === right[index]);
}

interface Attempt {
  at: number;
  kind: "done" | "absent" | "failed";
  asset: LibraryAssetView | null;
  reason: string | null;
}

/**
 * 收集「运行 × 类别」的最近一次尝试：产物、跳过、失败三种结局都算一次尝试，
 * 时间晚的优先（失败项用整条运行的结束时间，失败是运行结束时统一记录的）。
 */
function collectAttempts(input: BuildRecordInput): Map<string, Attempt> {
  const attempts = new Map<string, Attempt>();

  function record(key: string, attempt: Attempt): void {
    const current = attempts.get(key);
    if (current && current.at > attempt.at) return;
    attempts.set(key, attempt);
  }

  for (const group of input.library.groups) {
    for (const asset of group.items) {
      record(`${asset.extractionRunId}|${asset.category}`, {
        at: Date.parse(asset.createdAt),
        kind: "done",
        asset,
        reason: null,
      });
    }
    for (const item of group.skipped) {
      record(`${item.extractionRunId}|${item.category}`, {
        at: Date.parse(item.createdAt),
        kind: "absent",
        asset: null,
        reason: item.reason,
      });
    }
  }

  for (const run of input.runs) {
    for (const failure of run.error?.failures ?? []) {
      record(`${run.id}|${failure.category}`, {
        at: Date.parse(run.finishedAt ?? run.createdAt),
        kind: "failed",
        asset: null,
        reason: failure.message,
      });
    }
  }

  return attempts;
}

/**
 * 把一次运行展开成记录详情：平面图与来源照片取这次运行，产物取「同一批原图的全部运行」里
 * 每个类别最新的一次尝试。
 */
export function buildRecord(input: BuildRecordInput): ExtractionRecordView {
  const categories = input.categories ?? EXTRACTION_CATEGORIES;
  const attempts = collectAttempts(input);
  const group = input.runs.filter((run) => sameSources(run.sourceAssetIds, input.run.sourceAssetIds));
  const active = group.some(isActive);
  const thumbnails = new Map(input.sourceAssets.map((asset) => [asset.id, asset]));

  const products = categories.map((category): RecordProduct => {
    let latest: Attempt | null = null;
    for (const run of group) {
      const attempt = attempts.get(`${run.id}|${category.value}`);
      if (!attempt) continue;
      if (!latest || attempt.at > latest.at) latest = attempt;
    }

    const base = { category: category.value, label: category.label };
    if (latest?.kind === "done" && latest.asset) {
      return {
        ...base,
        state: "done",
        asset: latest.asset,
        skippedReason: null,
        failureReason: null,
      };
    }
    if (latest?.kind === "absent") {
      return {
        ...base,
        state: "absent",
        asset: null,
        skippedReason: latest.reason,
        failureReason: null,
      };
    }
    if (latest?.kind === "failed") {
      return {
        ...base,
        state: "failed",
        asset: null,
        skippedReason: null,
        failureReason: latest.reason,
      };
    }
    if (active) {
      return {
        ...base,
        state: input.run.currentCategory === category.value ? "pending" : "waiting",
        asset: null,
        skippedReason: null,
        failureReason: null,
      };
    }
    return { ...base, state: "idle", asset: null, skippedReason: null, failureReason: null };
  });

  return {
    runId: input.run.id,
    flatImageUrl: input.run.flatImageUrl,
    sourceAssets: input.run.sourceAssetIds
      .map((assetId) => thumbnails.get(assetId))
      .filter((asset): asset is RecordSourceAsset => asset !== undefined),
    products,
    createdAt: input.run.createdAt,
    active,
  };
}

/** 记录行的状态：`key` 决定颜色，`label` 是逐类点名的文案。 */
export interface RecordStatusView {
  key: "pass" | "skip" | "failed" | "seamFail" | "seamUnknown" | "pending";
  label: string;
}

/**
 * 记录行的状态（AC-14-6.4：记录行必须与详情一致）。
 *
 * 文案按每类的实际状态生成，不写死「图案跳过 · 纹理通过」：
 * - 有失败项 → 「有失败项」；
 * - 有类别判定为不存在 → 点名跳过的类别，其余出图的写「通过」；全部都跳过写「全部跳过」；
 * - 全部出图 → 再看每张产物的四方连续判定：有 `seamPass=false` 的写「×× 四方连续不通过」，
 *   `seamPass` 为 `null`（没判定）写「×× 四方连续未判定」，**不当作通过**；
 * - 只有全部 `seamPass === true` 才写「四方连续均通过」；
 * - 其余 → 「进行中」。
 */
export function recordStatus(record: ExtractionRecordView): RecordStatusView {
  const products = record.products;
  const absent = products.filter((product) => product.state === "absent");
  const done = products.filter((product) => product.state === "done");

  if (products.some((product) => product.state === "failed")) {
    return { key: "failed", label: EXTRACTION_UI_COPY.recordStatusFailed };
  }
  if (absent.length > 0) {
    const skipped = absent.map((product) => product.label).join("、");
    if (absent.length === products.length) {
      return { key: "skip", label: EXTRACTION_UI_COPY.recordStatusAllSkipped };
    }
    if (done.length > 0) {
      return {
        key: "skip",
        label: EXTRACTION_UI_COPY.recordStatusSkipped(
          skipped,
          done.map((product) => product.label).join("、"),
        ),
      };
    }
    return { key: "skip", label: EXTRACTION_UI_COPY.recordStatusSkippedOnly(skipped) };
  }
  if (done.length === products.length) {
    // 全部出图才算走到这里：逐张看四方连续判定，没通过/没判定的都不能写「均通过」。
    const notPassed = done.filter((product) => product.asset?.seamPass !== true);
    const labels = notPassed.map((product) => product.label).join("、");
    if (notPassed.some((product) => product.asset?.seamPass === false)) {
      return { key: "seamFail", label: EXTRACTION_UI_COPY.recordStatusSeamFail(labels) };
    }
    if (notPassed.length > 0) {
      return { key: "seamUnknown", label: EXTRACTION_UI_COPY.recordStatusSeamUnknown(labels) };
    }
    return { key: "pass", label: EXTRACTION_UI_COPY.recordStatusPass };
  }
  return { key: "pending", label: EXTRACTION_UI_COPY.recordStatusPending };
}
