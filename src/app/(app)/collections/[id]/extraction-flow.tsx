"use client";

import { useEffect, useMemo, useState } from "react";
import { buttonClass } from "@/components/ui/styles";
import { EXTRACTION_UI_COPY } from "@/modules/extraction/ui";
import type { ExtractionRunView } from "@/modules/extraction/view";
import type { RecordProduct, ExtractionRecordView } from "@/modules/extraction/record";
import type { CollectionAssetView } from "@/modules/media-collection/service";
import { ProductCard } from "./product-card";

/**
 * 三步提取流程（AC-14-2.2 ~ 2.4、AC-14-3.4 ~ 3.6、AC-14-5.5、AC-14-6.3、AC-14-8.2、AC-14-9.3）。
 *
 * 1. 选图：2 到 5 张，默认预选前 5 张，超出上限有提示；
 * 2. 融合：三个阶段的进度（读图 / 写成描述 / 重绘平面图）、进度条、可重新融合；
 * 3. 产物：图案与纹理两张卡，各带 3×3 平铺预览；判定为不存在时写明原话且不给下载。
 *
 * 阶段推进由本次运行的进度驱动（`flatImageUrl` 出现即融合完成）；运行期间用本地计时器
 * 把三个阶段「依次」点亮 —— 服务端只报「融合做完没有」，不报融合内部的子阶段。
 */
export interface ExtractionFlowProps {
  step: 1 | 2 | 3;
  assets: CollectionAssetView[];
  selected: ReadonlySet<string>;
  onToggle(assetId: string): void;
  onBackToCollection(): void;
  onStartFuse(): void;
  run: ExtractionRunView | null;
  record: ExtractionRecordView | null;
  onRefuse(): void;
  onToDerive(): void;
  onBackToPick(): void;
  onFinish(): void;
  onReExtract(category: string): void;
  onDownload(product: RecordProduct): void;
}

const MAX_SELECTED = 5;

function StepRail({ step }: { step: 1 | 2 | 3 }) {
  return (
    <ol aria-label={EXTRACTION_UI_COPY.stepsLabel} className="flex flex-wrap items-center gap-3 border-b border-line pb-4">
      {EXTRACTION_UI_COPY.stepTitles.map((title, index) => {
        const number = index + 1;
        const state = number === step ? "on" : number < step ? "done" : "todo";
        return (
          <li key={title} className="flex items-center gap-3">
            <span
              data-testid="extraction-step"
              data-step={number}
              data-state={state}
              className={[
                "flex items-center gap-2 text-footnote",
                state === "on" ? "font-medium text-ink" : "text-ink-tertiary",
              ].join(" ")}
            >
              <span
                className={[
                  "flex h-6 w-6 items-center justify-center rounded-sm text-caption font-semibold",
                  state === "on"
                    ? "bg-accent-strong text-on-inverse"
                    : state === "done"
                      ? "bg-positive-soft text-positive"
                      : "bg-soft text-ink-tertiary",
                ].join(" ")}
              >
                {state === "done" ? "✓" : number}
              </span>
              {title}
            </span>
            {index < EXTRACTION_UI_COPY.stepTitles.length - 1 ? (
              <span aria-hidden className="h-px w-6 bg-line" />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

export function ExtractionFlow({
  step,
  assets,
  selected,
  onToggle,
  onBackToCollection,
  onStartFuse,
  run,
  record,
  onRefuse,
  onToDerive,
  onBackToPick,
  onFinish,
  onReExtract,
  onDownload,
}: ExtractionFlowProps) {
  // 阶段与它所属的运行绑在一起：换一次运行（重新融合）时从第一阶段重新开始。
  const [phaseState, setPhaseState] = useState<{ runId: string | null; phase: number }>({
    runId: null,
    phase: 0,
  });
  const [maxHint, setMaxHint] = useState(false);

  const fused = Boolean(run?.flatImageUrl);
  const runActive = run ? run.status === "queued" || run.status === "running" : false;

  // 运行期间把三个阶段依次点亮：服务端只报「融合做完没有」，子阶段由本地计时器推进。
  useEffect(() => {
    if (step !== 2 || !runActive || fused) return;
    const runId = run?.id ?? null;
    const timer = window.setInterval(() => {
      setPhaseState((current) => ({
        runId,
        phase: Math.min(2, (current.runId === runId ? current.phase : 0) + 1),
      }));
    }, 700);
    return () => window.clearInterval(timer);
  }, [step, runActive, fused, run?.id]);

  const phase = phaseState.runId === (run?.id ?? null) ? phaseState.phase : 0;

  const phaseIndex = fused ? EXTRACTION_UI_COPY.phases.length : phase;
  const percent = fused ? 100 : Math.round((phaseIndex / EXTRACTION_UI_COPY.phases.length) * 100);

  const selectedAssets = useMemo(
    () => assets.filter((asset) => selected.has(asset.id)),
    [assets, selected],
  );

  function toggle(assetId: string): void {
    if (selected.has(assetId)) {
      onToggle(assetId);
      return;
    }
    if (selected.size >= MAX_SELECTED) {
      setMaxHint(true);
      window.setTimeout(() => setMaxHint(false), 2600);
      return;
    }
    onToggle(assetId);
  }

  return (
    <section className="mx-auto w-full max-w-6xl space-y-5" data-testid="extraction-flow" data-step={step}>
      <StepRail step={step} />

      {step === 1 ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 border-b border-line pb-3">
            <h2 className="text-heading font-semibold text-ink">{EXTRACTION_UI_COPY.step1Title}</h2>
            <span data-testid="extraction-pick-hint" className="text-footnote text-ink-tertiary">
              {EXTRACTION_UI_COPY.step1Hint(assets.length, selected.size)}
              {EXTRACTION_UI_COPY.step1HintSuffix}
            </span>
            <span className="flex-1" />
            <button
              type="button"
              data-testid="extraction-back-collection"
              onClick={onBackToCollection}
              className={buttonClass({ variant: "ghost", size: "sm" })}
            >
              {EXTRACTION_UI_COPY.step1Back}
            </button>
          </div>

          {assets.length === 0 ? (
            <p className="text-body text-ink-tertiary">{EXTRACTION_UI_COPY.step1Empty}</p>
          ) : (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {assets.map((asset) => {
                const picked = selected.has(asset.id);
                return (
                  <li key={asset.id}>
                    <button
                      type="button"
                      data-testid="extraction-pick"
                      data-asset-id={asset.id}
                      aria-pressed={picked}
                      onClick={() => toggle(asset.id)}
                      className={[
                        "relative block aspect-[4/3] w-full overflow-hidden rounded-md border bg-panel text-left transition-colors",
                        picked ? "border-accent-strong" : "border-line hover:border-line-strong",
                      ].join(" ")}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={asset.thumbnailUrl}
                        alt={asset.fileName}
                        className="absolute inset-0 h-full w-full object-cover"
                      />
                      {picked ? (
                        <span className="absolute left-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-sm bg-accent-strong text-caption font-semibold text-on-inverse">
                          ✓
                        </span>
                      ) : null}
                      <span className="absolute inset-x-0 bottom-0 truncate bg-panel/90 px-2 py-1 text-caption text-ink-secondary">
                        {asset.fileName}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-panel px-4 py-2.5">
            <span data-testid="extraction-pick-count" className="text-body text-ink-secondary">
              {EXTRACTION_UI_COPY.step1Selected(selected.size)}
            </span>
            <span className="flex-1" />
            {maxHint ? (
              <span data-testid="extraction-max-hint" className="text-footnote text-warning">
                {EXTRACTION_UI_COPY.step1MaxHint}
              </span>
            ) : null}
            <button
              type="button"
              data-testid="extraction-start"
              disabled={selected.size < 2}
              onClick={onStartFuse}
              className={buttonClass({ variant: "primary", size: "sm" })}
            >
              {EXTRACTION_UI_COPY.step1Start}
            </button>
          </div>
          {selected.size < 2 ? (
            <p data-testid="extraction-start-reason" className="text-footnote text-ink-tertiary">
              {EXTRACTION_UI_COPY.step1StartReason}
            </p>
          ) : null}
        </div>
      ) : null}

      {step === 2 ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 border-b border-line pb-3">
            <h2 className="text-heading font-semibold text-ink">{EXTRACTION_UI_COPY.step2Title}</h2>
            <span className="text-footnote text-ink-tertiary">{EXTRACTION_UI_COPY.step2Hint}</span>
          </div>

          <div className="grid gap-5 lg:grid-cols-[304px_minmax(0,1fr)]">
            <div className="space-y-2">
              <p className="text-caption text-ink-tertiary">
                {EXTRACTION_UI_COPY.step2Sources} · {selectedAssets.length} 张
              </p>
              <ul className="space-y-2">
                {selectedAssets.map((asset) => (
                  <li
                    key={asset.id}
                    className="flex items-center gap-3 rounded-md border border-line bg-panel p-2"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={asset.thumbnailUrl}
                      alt={asset.fileName}
                      className="h-10 w-14 shrink-0 rounded-sm border border-line object-cover"
                    />
                    <span className="min-w-0 truncate text-footnote text-ink-secondary">
                      {asset.fileName}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <p className="text-caption text-ink-tertiary">{EXTRACTION_UI_COPY.step2Flat}</p>
                <p data-testid="extraction-fuse-state" className="text-footnote text-ink-secondary">
                  {fused
                    ? EXTRACTION_UI_COPY.step2Done
                    : run
                      ? EXTRACTION_UI_COPY.step2Running
                      : EXTRACTION_UI_COPY.step2Idle}
                </p>
              </div>

              <div
                data-testid="extraction-stage"
                data-state={fused ? "done" : run ? "running" : "idle"}
                className="relative flex aspect-[16/10] items-center justify-center overflow-hidden rounded-lg border border-line bg-soft"
              >
                {fused && run?.flatImageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    data-testid="extraction-flat"
                    src={run.flatImageUrl}
                    alt={EXTRACTION_UI_COPY.step2Flat}
                    className="absolute inset-0 h-full w-full object-cover"
                  />
                ) : (
                  <div className="max-w-sm space-y-1 px-6 text-center">
                    <p className="text-body font-medium text-ink">
                      {run ? EXTRACTION_UI_COPY.phaseRunning(EXTRACTION_UI_COPY.phases[phaseIndex] ?? "") : EXTRACTION_UI_COPY.step2IdleTitle}
                    </p>
                    <p className="text-footnote text-ink-tertiary">
                      {run
                        ? EXTRACTION_UI_COPY.phaseBodies[phaseIndex] ?? ""
                        : EXTRACTION_UI_COPY.step2IdleBody}
                    </p>
                  </div>
                )}
                <span
                  role="progressbar"
                  aria-label={EXTRACTION_UI_COPY.step2Title}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                  data-testid="extraction-progress"
                  className="absolute inset-x-0 bottom-0 h-0.5 bg-line"
                >
                  <span
                    className="block h-full bg-accent-strong transition-[width] duration-300"
                    style={{ width: `${percent}%` }}
                  />
                </span>
              </div>

              <ul data-testid="extraction-phases" className="flex flex-wrap gap-2">
                {EXTRACTION_UI_COPY.phases.map((phaseName, index) => {
                  const state =
                    index < phaseIndex ? "done" : index === phaseIndex && !fused ? "now" : "todo";
                  return (
                    <li
                      key={phaseName}
                      data-testid="extraction-phase"
                      data-phase={index}
                      data-state={state}
                      className={[
                        "rounded-sm px-2.5 py-1 text-caption",
                        state === "done"
                          ? "bg-positive-soft text-positive"
                          : state === "now"
                            ? "bg-accent-strong/10 font-medium text-accent-strong"
                            : "bg-panel text-ink-tertiary",
                      ].join(" ")}
                    >
                      {phaseName}
                    </li>
                  );
                })}
              </ul>

              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-panel px-4 py-2.5">
                <span className="text-footnote text-ink-tertiary">{EXTRACTION_UI_COPY.step2Note}</span>
                <span className="flex-1" />
                <button
                  type="button"
                  data-testid="extraction-back-pick"
                  onClick={onBackToPick}
                  className={buttonClass({ variant: "ghost", size: "sm" })}
                >
                  {EXTRACTION_UI_COPY.step2Back}
                </button>
                <button
                  type="button"
                  data-testid="extraction-refuse"
                  onClick={onRefuse}
                  className={buttonClass({ variant: "secondary", size: "sm" })}
                >
                  {EXTRACTION_UI_COPY.step2Refuse}
                </button>
                <button
                  type="button"
                  data-testid="extraction-to-derive"
                  disabled={!fused}
                  onClick={onToDerive}
                  className={buttonClass({ variant: "primary", size: "sm" })}
                >
                  {EXTRACTION_UI_COPY.step2ToDerive}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 border-b border-line pb-3">
            <span aria-hidden className="h-1.5 w-1.5 rounded-sm bg-positive" />
            <span className="text-footnote text-ink-secondary">{EXTRACTION_UI_COPY.step3Bar}</span>
            <span className="flex-1" />
            <button
              type="button"
              data-testid="extraction-back-fuse"
              onClick={onBackToPick}
              className={buttonClass({ variant: "ghost", size: "sm" })}
            >
              {EXTRACTION_UI_COPY.step3Back}
            </button>
            <button
              type="button"
              data-testid="extraction-finish"
              onClick={onFinish}
              className={buttonClass({ variant: "primary", size: "sm" })}
            >
              {EXTRACTION_UI_COPY.step3Finish}
            </button>
          </div>

          <div className="grid gap-5 md:grid-cols-2">
            {(record?.products ?? []).map((product) => (
              <ProductCard
                key={product.category}
                product={product}
                onReExtract={onReExtract}
                onDownload={onDownload}
              />
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
