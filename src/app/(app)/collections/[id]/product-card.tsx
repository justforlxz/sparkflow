"use client";

import { ImageLightbox } from "@/components/ui/ImageLightbox";
import { Pill } from "@/components/ui/Pill";
import { buttonClass, CHECKBOX_CLASS } from "@/components/ui/styles";
import { LIBRARY_COPY } from "@/modules/extraction/constants";
import type { RecordProduct } from "@/modules/extraction/record";
import { SEAM_THRESHOLD } from "@/modules/extraction/seamless-threshold";
import { EXTRACTION_UI_COPY } from "@/modules/extraction/ui";
import { COLLECTION_UI_COPY } from "@/modules/media-collection/ui";

/**
 * 一张产物卡（第三步与记录详情共用，MKACG-1053 AC-14-5.5、6.3、8.2）。
 *
 * 四种结局各有各的说法，不互相顶替：
 * - `done`：产物图（点开站内弹窗看大图，不打开新标签页）、3×3 平铺预览、四方连续结论与实测数值、
 *   下载真实 PNG；
 * - `absent`：写明「视觉判定为不存在」并展示模型原话，**不给下载按钮**；
 * - `failed`：写明生图失败的可读原因，可以单独重新提取这一类；
 * - 运行中/未开始：如实写「处理中 / 等待中 / 未提取」，不放假图。
 */
export interface ProductCardProps {
  product: RecordProduct;
  onDownload(product: RecordProduct): void;
  /** 只重跑这一类；判定为不存在或未出图时不显示入口。 */
  onReExtract?(category: string): void;
  /** 删除这一条素材（记录详情里才有）。 */
  onDeleteAsset?(assetId: string): void;
  /** 批量删除的勾选状态（记录详情里才有）。 */
  selected?: boolean;
  onToggleSelect?(assetId: string): void;
}

/** 角标的无障碍名称：可见文字是「含水印」，原因跟在后面。 */
function watermarkLabel(note: string | null): string {
  return note ? `${LIBRARY_COPY.watermarkBadge}：${note}` : LIBRARY_COPY.watermarkBadge;
}

export function ProductCard({
  product,
  onDownload,
  onReExtract,
  onDeleteAsset,
  selected = false,
  onToggleSelect,
}: ProductCardProps) {
  return (
    <article
      data-testid="product-card"
      data-category={product.category}
      data-state={product.state}
      className="flex flex-col gap-3 rounded-lg border border-line bg-panel p-3"
    >
      <div className="flex items-center gap-2 border-b border-line pb-2">
        <h3 className="text-body-lg font-semibold text-ink">{product.label}</h3>
        <span className="rounded-sm bg-soft px-1.5 py-0.5 text-caption text-ink-tertiary">
          {product.category}
        </span>
        <span className="flex-1" />
        {product.state === "done" && onReExtract ? (
          <button
            type="button"
            data-testid="product-reextract"
            data-category={product.category}
            onClick={() => onReExtract(product.category)}
            className={buttonClass({ variant: "ghost", size: "sm" })}
          >
            {EXTRACTION_UI_COPY.reExtract}
          </button>
        ) : null}
      </div>

      {product.state === "done" && product.asset ? (
        <>
          {/* 站内弹窗看大图，不打开新标签页（docs/prd/07 MUST 1、MUST 4）。 */}
          <div className="relative aspect-square">
            <ImageLightbox
              image={product.asset}
              openLabel={EXTRACTION_UI_COPY.viewBig}
              closeLabel={EXTRACTION_UI_COPY.close}
              triggerClassName="absolute inset-0 block"
              thumbnailClassName="absolute inset-0 h-full w-full rounded-md border border-line object-cover"
            />
            {/* 没去掉上游水印的产物：角上标「含水印」，原因挂在 title 与 aria-label 上（MKACG-1004）。
                角标**自己接收指针事件**（正是不能写 pointer-events-none）：鼠标落在角标上时
                `title` 才会显示原因；`tabIndex` 让键盘与读屏用户也能听到同一条原因。 */}
            {product.asset.watermarkRemoved ? null : (
              <Pill
                data-testid="library-watermark-badge"
                tone="warning"
                title={product.asset.watermarkNote ?? undefined}
                tabIndex={0}
                aria-label={watermarkLabel(product.asset.watermarkNote)}
                className="absolute left-2 top-2"
              >
                {LIBRARY_COPY.watermarkBadge}
              </Pill>
            )}
            {onToggleSelect ? (
              <label className="absolute bottom-2 left-2 flex items-center gap-1.5 rounded-sm bg-panel/90 px-1.5 py-1 text-caption text-ink-secondary">
                <input
                  type="checkbox"
                  data-testid="product-select"
                  data-category={product.category}
                  className={CHECKBOX_CLASS}
                  checked={selected}
                  onChange={() => onToggleSelect(product.asset?.id ?? "")}
                  aria-label={`${LIBRARY_COPY.librarySelectLabel}：${product.asset.fileName}`}
                />
              </label>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="mb-1 flex justify-between text-caption text-ink-tertiary">
                <span>{EXTRACTION_UI_COPY.productLabel}</span>
                <span>
                  {product.asset.width ?? "—"}×{product.asset.height ?? "—"}
                </span>
              </p>
              <div className="aspect-square overflow-hidden rounded-sm border border-line">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={product.asset.url} alt="" className="h-full w-full object-cover" />
              </div>
            </div>
            <div>
              <p className="mb-1 flex justify-between text-caption text-ink-tertiary">
                <span>{EXTRACTION_UI_COPY.tileLabel}</span>
                <span data-testid="product-seam">
                  {EXTRACTION_UI_COPY.seamLabel(
                    product.asset.seamScore === null ? "—" : product.asset.seamScore.toFixed(1),
                  )}
                </span>
              </p>
              <div
                data-testid="product-tile"
                className="aspect-square rounded-sm border border-line"
                style={{
                  backgroundImage: `url('${product.asset.url}')`,
                  backgroundSize: "33.333% 33.333%",
                  backgroundRepeat: "repeat",
                }}
              />
            </div>
          </div>
          <div
            data-testid="product-seam-status"
            data-pass={product.asset.seamPass ? "true" : "false"}
            className={[
              "flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-footnote",
              product.asset.seamPass
                ? "bg-positive-soft text-positive"
                : "bg-danger-soft text-danger",
            ].join(" ")}
          >
            <span className="font-medium">
              {product.asset.seamPass
                ? EXTRACTION_UI_COPY.seamPass
                : EXTRACTION_UI_COPY.seamFail}
            </span>
            <span className="text-ink-secondary">
              {EXTRACTION_UI_COPY.seamMetric(
                product.asset.seamScore === null ? "—" : product.asset.seamScore.toFixed(1),
                SEAM_THRESHOLD.toFixed(1),
              )}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="product-download"
              data-category={product.category}
              onClick={() => onDownload(product)}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              {EXTRACTION_UI_COPY.download}
            </button>
            {onDeleteAsset ? (
              <button
                type="button"
                data-testid="product-delete"
                data-category={product.category}
                onClick={() => {
                  if (product.asset) onDeleteAsset(product.asset.id);
                }}
                className={buttonClass({ variant: "ghost", size: "sm" })}
              >
                {COLLECTION_UI_COPY.deleteAssetAction}
              </button>
            ) : null}
          </div>
        </>
      ) : product.state === "absent" ? (
        <>
          <div className="flex aspect-square items-center justify-center rounded-md border border-line bg-soft p-6">
            <div className="space-y-1 text-center">
              <p className="text-body font-medium text-ink">{EXTRACTION_UI_COPY.skipTitle}</p>
              <p className="text-footnote text-ink-secondary">{EXTRACTION_UI_COPY.skipBody}</p>
              <p data-testid="product-skip-reason" className="text-footnote text-ink-tertiary">
                {product.skippedReason}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-line px-3 py-2 text-footnote">
            <span className="font-medium text-ink-tertiary">{EXTRACTION_UI_COPY.skipBadge}</span>
            <span className="text-ink-tertiary">{EXTRACTION_UI_COPY.skipMetric}</span>
          </div>
        </>
      ) : product.state === "failed" ? (
        <div
          data-testid="product-failure"
          className="flex aspect-square flex-col items-center justify-center gap-2 rounded-md border border-danger/40 bg-danger-soft p-6 text-center"
        >
          <p className="text-body font-medium text-danger">{EXTRACTION_UI_COPY.failedTitle}</p>
          <p
            data-testid="product-failure-reason"
            className="text-footnote text-ink-secondary"
            title={product.failureReason ?? undefined}
          >
            {product.failureReason}
          </p>
          {onReExtract ? (
            <button
              type="button"
              data-testid="product-reextract"
              data-category={product.category}
              onClick={() => onReExtract(product.category)}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              {EXTRACTION_UI_COPY.reExtract}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="flex aspect-square items-center justify-center rounded-md border border-dashed border-line p-6 text-center text-footnote text-ink-tertiary">
          {product.state === "pending"
            ? EXTRACTION_UI_COPY.processing
            : product.state === "waiting"
              ? EXTRACTION_UI_COPY.waiting
              : EXTRACTION_UI_COPY.emptyProducts}
        </div>
      )}
    </article>
  );
}
