"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchJson } from "@/components/api";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ImageLightbox } from "@/components/ui/ImageLightbox";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { buttonClass, TEXT_LINK_CLASS } from "@/components/ui/styles";
import { useToast } from "@/components/ui/Toast";
import { EXTRACTION_CATEGORIES } from "@/modules/extraction/categories";
import { EXTRACTION_POLL_INTERVAL_MS, LIBRARY_COPY } from "@/modules/extraction/constants";
import { duplicateLibraryAssets } from "@/modules/extraction/library-edit";
import { buildRecord, recordStatus, type ExtractionRecordView } from "@/modules/extraction/record";
import { isActiveRun } from "@/modules/extraction/summary";
import { EXTRACTION_UI_COPY } from "@/modules/extraction/ui";
import type { ExtractionRunView, LibraryView } from "@/modules/extraction/view";
import type { CollectionDetailView } from "@/modules/media-collection/service";
import { COLLECTION_UI_COPY } from "@/modules/media-collection/ui";
import { CollectionDialog } from "../collection-dialog";
import { CollectionNameDialog } from "../collection-name-dialog";
import { ExtractionFlow } from "./extraction-flow";
import { ProductCard } from "./product-card";

/**
 * 资源夹详情：工作台（照片 + 提取记录）+ 三步提取流程（AC-14-1 ~ AC-14-11）。
 *
 * 三个界面共用一份状态（`screen`）：工作台、三步提取、记录回看。数据都来自服务端：
 * 提取运行（`GET .../extractions`）与素材库（`GET .../library`），有未终态运行时轮询，
 * 全部进终态后刷新一次素材库与页面计数。
 *
 * 「单类重新提取」新建一次运行（ADR 0014 第 2 节）；记录详情按「同一批原图的全部运行」
 * 取每个类别最新的一次尝试（`modules/extraction/record.ts`），因此另一张卡的图片地址不变。
 */
export interface CollectionWorkspaceProps {
  collection: CollectionDetailView;
  initialRuns: ExtractionRunView[];
  initialLibrary: LibraryView;
}

type Screen =
  | { kind: "workbench" }
  | { kind: "extract"; step: 1 | 2 | 3; runId: string | null }
  | { kind: "record"; runId: string };

const ALL_CATEGORIES = EXTRACTION_CATEGORIES.map((category) => category.value);

function formatWhen(value: string): string {
  const date = new Date(value);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (sameDay) return `今天 ${time}`;
  return `${date.getMonth() + 1}-${String(date.getDate()).padStart(2, "0")} ${time}`;
}

export function CollectionWorkspace({
  collection,
  initialRuns,
  initialLibrary,
}: CollectionWorkspaceProps) {
  const router = useRouter();
  const toast = useToast();
  const assets = collection.assets;

  const [screen, setScreen] = useState<Screen>({ kind: "workbench" });
  const [runs, setRuns] = useState(initialRuns);
  const [library, setLibrary] = useState(initialLibrary);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [hiddenRuns, setHiddenRuns] = useState<Set<string>>(() => new Set());
  // 已经删掉、但撤销窗口还没结束的素材：界面先当它们不存在，窗口结束才真的发 DELETE。
  const [hiddenAssets, setHiddenAssets] = useState<Set<string>>(() => new Set());
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // 批量删除素材：勾选集合与待确认的动作（`delete` 删选中、`stale` 只保留最新）。
  const [selectedAssets, setSelectedAssets] = useState<Set<string>>(() => new Set());
  const [confirmingAssets, setConfirmingAssets] = useState<{
    kind: "delete" | "stale";
    ids: string[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** 撤销窗口内已经删掉的素材：界面按「看不见」算，服务端那一份不动。 */
  const visibleLibrary = useMemo<LibraryView>(() => {
    if (hiddenAssets.size === 0) return library;
    return {
      groups: library.groups.map((group) => ({
        ...group,
        items: group.items.filter((item) => !hiddenAssets.has(item.id)),
      })),
      total: Math.max(0, library.total - hiddenAssets.size),
    };
  }, [library, hiddenAssets]);

  /** 「只保留最新」要清理的重复产物：同一运行同一类别的旧数据（重跑叠加的历史遗留）。 */
  const staleAssets = useMemo(() => duplicateLibraryAssets(visibleLibrary), [visibleLibrary]);

  const visibleRuns = useMemo(
    () => runs.filter((run) => !hiddenRuns.has(run.id)),
    [runs, hiddenRuns],
  );
  const polling = useMemo(() => runs.some(isActiveRun), [runs]);

  // 有未终态运行时轮询：运行创建接口返回后也有反馈，不必等下一次整页刷新。
  useEffect(() => {
    if (!polling) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      fetchJson<{ runs: ExtractionRunView[] }>(`/api/collections/${collection.id}/extractions`)
        .then((data) => {
          if (cancelled) return;
          setRuns(data.runs);
          setError(null);
        })
        .catch((cause: unknown) => {
          if (cancelled) return;
          setError(cause instanceof Error ? cause.message : "提取进度更新失败");
        });
    }, EXTRACTION_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [polling, collection.id]);

  // 全部进终态后刷新一次素材库与页面计数（侧栏「资源夹」的照片数也要跟着变）。
  // 上一轮是否在轮询放在 ref 里：它只用于判断「刚刚全部进终态」，不参与渲染。
  const wasPolling = useRef(polling);
  useEffect(() => {
    if (wasPolling.current && !polling) {
      fetchJson<LibraryView>(`/api/collections/${collection.id}/library`)
        .then((data) => {
          setLibrary(data);
          router.refresh();
        })
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : "素材库刷新失败");
        });
    }
    wasPolling.current = polling;
  }, [polling, collection.id, router]);

  const startExtraction = useCallback(
    async (sourceAssetIds: string[], categories: string[]): Promise<ExtractionRunView> => {
      const data = await fetchJson<{ run: ExtractionRunView }>(
        `/api/collections/${collection.id}/extractions`,
        { method: "POST", body: JSON.stringify({ sourceAssetIds, categories }) },
      );
      setRuns((current) => [data.run, ...current]);
      return data.run;
    },
    [collection.id],
  );

  const selectedInOrder = useMemo(
    () => assets.filter((asset) => selected.has(asset.id)).map((asset) => asset.id),
    [assets, selected],
  );

  const activeRun = useMemo(() => {
    if (screen.kind !== "extract" || !screen.runId) return null;
    return runs.find((run) => run.id === screen.runId) ?? null;
  }, [screen, runs]);

  const activeRecord = useMemo(() => {
    if (!activeRun) return null;
    return buildRecord({ run: activeRun, runs, library: visibleLibrary, sourceAssets: assets });
  }, [activeRun, runs, visibleLibrary, assets]);

  const recordView = useMemo(() => {
    if (screen.kind !== "record") return null;
    const run = runs.find((item) => item.id === screen.runId);
    if (!run) return null;
    return buildRecord({ run, runs, library: visibleLibrary, sourceAssets: assets });
  }, [screen, runs, visibleLibrary, assets]);

  function beginExtraction(): void {
    setSelected(new Set(assets.slice(0, 5).map((asset) => asset.id)));
    setScreen({ kind: "extract", step: 1, runId: null });
  }

  function toggleSelected(assetId: string): void {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(assetId)) next.delete(assetId);
      else next.add(assetId);
      return next;
    });
  }

  /**
   * 开始融合 / 重新融合：两者只是按钮文案不同，动作完全一样（用当前选中的图新建一次运行），
   * 因此合成一个函数，`failureText` 只用于把失败说得贴合用户刚做的动作。
   * 连点两下不该建出两次运行：第一次点击就把按钮置忙，第二次直接忽略。
   */
  async function startFusion(failureText: string): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const run = await startExtraction(selectedInOrder, ALL_CATEGORIES);
      setScreen({ kind: "extract", step: 2, runId: run.id });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : failureText);
    } finally {
      setBusy(false);
    }
  }

  async function reExtract(category: string): Promise<void> {
    if (screen.kind !== "extract" || !activeRun) return;
    setBusy(true);
    setError(null);
    try {
      const run = await startExtraction(activeRun.sourceAssetIds, [category]);
      setScreen({ kind: "record", runId: run.id });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "重新提取失败");
    } finally {
      setBusy(false);
    }
  }

  function download(product: { label: string; asset: { url: string; fileName: string } | null }): void {
    if (!product.asset) return;
    const link = document.createElement("a");
    link.href = product.asset.url;
    link.download = product.asset.fileName || `${product.label}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    toast.show(EXTRACTION_UI_COPY.downloadToast(product.label), { tone: "success" });
  }

  async function deleteCollection(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await fetchJson(`/api/collections/${collection.id}`, { method: "DELETE" });
      router.push("/collections");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除失败");
      setBusy(false);
    }
  }

  /**
   * 删除素材（逐条或批量）：先从界面拿走，撤销窗口结束才真的发 DELETE（AC-DEL2-3）。
   * 撤销窗口内再点「撤销」只是取消这次提交，服务端那一份一直没动。
   */
  function removeAssets(assetIds: string[]): void {
    if (assetIds.length === 0) return;
    const ids = new Set(assetIds);
    setHiddenAssets((current) => new Set([...current, ...ids]));
    setSelectedAssets((current) => new Set([...current].filter((id) => !ids.has(id))));
    toast.show(COLLECTION_UI_COPY.deleteAssetToast(ids.size), {
      tone: "success",
      action: {
        label: COLLECTION_UI_COPY.undo,
        onAction: () =>
          setHiddenAssets((current) => new Set([...current].filter((id) => !ids.has(id)))),
        onExpire: () => {
          void Promise.all(
            [...ids].map((assetId) =>
              fetchJson(`/api/library/${assetId}`, { method: "DELETE" }).catch((cause: unknown) => {
                throw cause instanceof Error ? cause : new Error(COLLECTION_UI_COPY.deleteAssetFailed);
              }),
            ),
          )
            .then(() => router.refresh())
            .catch((cause: unknown) => {
              setError(cause instanceof Error ? cause.message : COLLECTION_UI_COPY.deleteAssetFailed);
              setHiddenAssets((current) => new Set([...current].filter((id) => !ids.has(id))));
            });
        },
      },
    });
  }

  function toggleSelectedAsset(assetId: string): void {
    setSelectedAssets((current) => {
      const next = new Set(current);
      if (next.has(assetId)) next.delete(assetId);
      else next.add(assetId);
      return next;
    });
  }

  function confirmAssetRemoval(): void {
    const target = confirmingAssets;
    if (!target) return;
    setConfirmingAssets(null);
    removeAssets(target.ids);
  }

  /** 删除一条记录：先从界面拿走，撤销窗口结束才真的发 DELETE（与素材删除同一套语义）。 */
  function removeRecord(runId: string): void {
    setHiddenRuns((current) => new Set(current).add(runId));
    setScreen({ kind: "workbench" });
    toast.show(COLLECTION_UI_COPY.recordDeletedToast, {
      tone: "success",
      action: {
        label: COLLECTION_UI_COPY.undo,
        onAction: () =>
          setHiddenRuns((current) => {
            const next = new Set(current);
            next.delete(runId);
            return next;
          }),
        onExpire: () => {
          void fetchJson(`/api/collections/${collection.id}/extractions/${runId}`, {
            method: "DELETE",
          })
            .then(() => {
              setRuns((current) => current.filter((run) => run.id !== runId));
              router.refresh();
            })
            .catch((cause: unknown) => {
              setError(cause instanceof Error ? cause.message : "删除记录失败");
              setHiddenRuns((current) => {
                const next = new Set(current);
                next.delete(runId);
                return next;
              });
            });
        },
      },
    });
  }

  if (screen.kind === "extract") {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-4">
        {error ? <ErrorState message={error} /> : null}
        <ExtractionFlow
          step={screen.step}
          assets={assets}
          selected={selected}
          onToggle={toggleSelected}
          onBackToCollection={() => setScreen({ kind: "workbench" })}
          onStartFuse={() => void startFusion("发起提取失败")}
          run={activeRun}
          record={activeRecord}
          onRefuse={() => void startFusion("重新融合失败")}
          onToDerive={() => setScreen({ kind: "extract", step: 3, runId: screen.runId })}
          onBackToPick={() => setScreen({ kind: "extract", step: 2, runId: screen.runId })}
          onFinish={() => setScreen({ kind: "workbench" })}
          onReExtract={(category) => void reExtract(category)}
          onDownload={download}
        />
      </div>
    );
  }

  if (screen.kind === "record") {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-4">
        {error ? <ErrorState message={error} /> : null}
        {recordView ? (
          <RecordDetail
            record={recordView}
            onBack={() => setScreen({ kind: "workbench" })}
            onDelete={() => removeRecord(recordView.runId)}
            onAgain={() => {
              const run = runs.find((item) => item.id === recordView.runId);
              const alive = (run?.sourceAssetIds ?? []).filter((id) =>
                assets.some((asset) => asset.id === id),
              );
              if (alive.length < 2) {
                toast.show(COLLECTION_UI_COPY.recordAgainTooFew(alive.length), { tone: "danger" });
                return;
              }
              setSelected(new Set(alive));
              setScreen({ kind: "extract", step: 1, runId: null });
            }}
            onReExtract={(category) => {
              const run = runs.find((item) => item.id === recordView.runId);
              if (!run) return;
              setBusy(true);
              void startExtraction(run.sourceAssetIds, [category])
                .then((created) => setScreen({ kind: "record", runId: created.id }))
                .catch((cause: unknown) =>
                  setError(cause instanceof Error ? cause.message : "重新提取失败"),
                )
                .finally(() => setBusy(false));
            }}
            onDownload={download}
            onDeleteAsset={(assetId) => removeAssets([assetId])}
            selection={{
              selected: selectedAssets,
              staleCount: staleAssets.length,
              onToggle: toggleSelectedAsset,
              onClear: () => setSelectedAssets(new Set()),
              onDeleteSelected: () =>
                setConfirmingAssets({ kind: "delete", ids: [...selectedAssets] }),
              onKeepLatest: () =>
                setConfirmingAssets({
                  kind: "stale",
                  ids: staleAssets.map((asset) => asset.id),
                }),
            }}
          />
        ) : (
          <EmptyState message={COLLECTION_UI_COPY.recordNotFound} />
        )}

        {/* 二次确认（AC-DEL2-2）：批量删除与「只保留最新」都先问一次。 */}
        <ConfirmDialog
          open={confirmingAssets !== null}
          danger
          title={
            confirmingAssets?.kind === "stale"
              ? LIBRARY_COPY.keepLatestConfirmTitle
              : LIBRARY_COPY.deleteConfirmTitle
          }
          body={
            confirmingAssets?.kind === "stale"
              ? LIBRARY_COPY.keepLatestConfirmBody(confirmingAssets.ids.length)
              : confirmingAssets
                ? LIBRARY_COPY.deleteConfirmBody(confirmingAssets.ids.length)
                : null
          }
          confirmLabel={LIBRARY_COPY.confirmDelete}
          cancelLabel={LIBRARY_COPY.cancelAction}
          confirmTestId="library-delete-confirm"
          cancelTestId="library-delete-cancel"
          onConfirm={confirmAssetRemoval}
          onCancel={() => setConfirmingAssets(null)}
        />
      </div>
    );
  }

  return (
    <section className="mx-auto w-full max-w-6xl space-y-4" data-testid="collection-workbench">
      <div className="space-y-2">
        <Link href="/collections" className={`text-footnote ${TEXT_LINK_CLASS}`}>
          ← {COLLECTION_UI_COPY.listTitle}
        </Link>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-title font-semibold text-ink">{collection.name}</h1>
            <p data-testid="collection-hint" className="text-body text-ink-secondary">
              {assets.length < 2
                ? COLLECTION_UI_COPY.hintFew(assets.length)
                : COLLECTION_UI_COPY.hintMany(assets.length)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <CollectionDialog
              mode="edit"
              collection={{
                id: collection.id,
                values: {
                  name: collection.name,
                  platform: collection.platform ?? "",
                  sourceUrl: collection.sourceUrl ?? "",
                  sourceTitle: collection.sourceTitle ?? "",
                  sourceBody: collection.sourceBody ?? "",
                },
                assets,
              }}
            />
            <CollectionNameDialog
              collectionId={collection.id}
              initialName={collection.name}
              source={{
                platform: collection.platform ?? "",
                sourceUrl: collection.sourceUrl ?? "",
                sourceTitle: collection.sourceTitle ?? "",
                sourceBody: collection.sourceBody ?? "",
              }}
              trigger={(open) => (
                <button
                  type="button"
                  data-testid="collection-rename"
                  onClick={open}
                  className={buttonClass({ variant: "ghost", size: "sm" })}
                >
                  {COLLECTION_UI_COPY.renameAction}
                </button>
              )}
            />
            <button
              type="button"
              data-testid="collection-delete"
              onClick={() => setConfirmingDelete(true)}
              className={buttonClass({ variant: "ghost", size: "sm" })}
            >
              {COLLECTION_UI_COPY.deleteAction}
            </button>
            <button
              type="button"
              data-testid="collection-start"
              disabled={assets.length < 2 || busy}
              onClick={beginExtraction}
              className={buttonClass({ variant: "primary", size: "sm" })}
            >
              {assets.length < 2
                ? COLLECTION_UI_COPY.startExtractionDisabled
                : COLLECTION_UI_COPY.startExtraction}
            </button>
          </div>
        </div>
      </div>

      {error ? <ErrorState message={error} /> : null}

      <div className="grid gap-6 min-[1160px]:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-3">
          {assets.length === 0 ? (
            <EmptyState
              message={COLLECTION_UI_COPY.emptyAssets}
              hint={COLLECTION_UI_COPY.emptyAssetsHint}
            />
          ) : (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {assets.map((asset) => (
                <li key={asset.id} className="relative">
                  <div className="relative aspect-[4/3] overflow-hidden rounded-md border border-line bg-panel">
                    {/* 点开在站内弹窗看原图，不打开新标签页（docs/prd/07「图片预览」）。 */}
                    <ImageLightbox
                      image={asset}
                      openLabel={EXTRACTION_UI_COPY.viewBig}
                      closeLabel={EXTRACTION_UI_COPY.close}
                      triggerClassName="absolute inset-0 block"
                      thumbnailClassName="absolute inset-0 h-full w-full object-cover"
                    />
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-panel/90 px-2 py-1 text-caption text-ink-secondary">
                      {asset.fileName}
                    </span>
                  </div>
                  <button
                    type="button"
                    data-testid="collection-asset-remove"
                    data-asset-id={asset.id}
                    onClick={() => {
                      void fetchJson(`/api/collections/${collection.id}/assets/${asset.id}`, {
                        method: "DELETE",
                      })
                        .then(() => {
                          toast.show(COLLECTION_UI_COPY.removedToast, { tone: "success" });
                          router.refresh();
                        })
                        .catch((cause: unknown) =>
                          setError(cause instanceof Error ? cause.message : "移出失败"),
                        );
                    }}
                    className={buttonClass({
                      variant: "secondary",
                      size: "sm",
                      className: "absolute right-1.5 top-1.5",
                    })}
                  >
                    {COLLECTION_UI_COPY.removeAsset}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <aside className="min-w-0 space-y-2 border-line min-[1160px]:border-l min-[1160px]:pl-5">
          <div className="flex items-baseline gap-2 border-b border-line pb-2">
            <h2 className="text-body-lg font-semibold text-ink">
              {COLLECTION_UI_COPY.recordsTitle}
            </h2>
            <span className="text-caption text-ink-tertiary">{COLLECTION_UI_COPY.recordsHint}</span>
          </div>
          {visibleRuns.length === 0 ? (
            <p className="px-1 py-4 text-footnote text-ink-tertiary">
              {COLLECTION_UI_COPY.recordsEmpty}
            </p>
          ) : (
            <ul className="space-y-1">
              {visibleRuns.map((run) => {
                const record = buildRecord({ run, runs, library: visibleLibrary, sourceAssets: assets });
                const status = recordStatus(record);
                return (
                  <li key={run.id}>
                    <button
                      type="button"
                      data-testid="record-row"
                      data-run-id={run.id}
                      onClick={() => setScreen({ kind: "record", runId: run.id })}
                      className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-soft"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body text-ink">
                          {formatWhen(run.createdAt)}
                        </span>
                        <span className="block truncate text-caption text-ink-tertiary">
                          {COLLECTION_UI_COPY.recordMeta(
                            run.sourceAssetIds.length,
                            assets.find((asset) => asset.id === run.sourceAssetIds[0])?.fileName ??
                              null,
                          )}
                        </span>
                      </span>
                      <span
                        data-testid="record-status"
                        data-status={status.key}
                        className={[
                          "shrink-0 text-caption font-medium",
                          status.key === "pass"
                            ? "text-positive"
                            : status.key === "failed" || status.key === "seamFail"
                              ? "text-danger"
                              : status.key === "skip" || status.key === "seamUnknown"
                                ? "text-warning"
                                : "text-ink-tertiary",
                        ].join(" ")}
                      >
                        {status.label}
                      </span>
                      <span className="shrink-0 text-caption text-accent-strong">
                        {COLLECTION_UI_COPY.recordOpen}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>
      </div>

      <ConfirmDialog
        open={confirmingDelete}
        danger
        title={COLLECTION_UI_COPY.deleteConfirmTitle}
        body={COLLECTION_UI_COPY.deleteConfirmBody}
        confirmLabel={COLLECTION_UI_COPY.deleteConfirmAction}
        cancelLabel={COLLECTION_UI_COPY.cancelAction}
        busy={busy}
        confirmTestId="collection-delete-confirm"
        cancelTestId="collection-delete-cancel"
        onConfirm={() => void deleteCollection()}
        onCancel={() => setConfirmingDelete(false)}
      />
    </section>
  );
}

interface RecordDetailProps {
  record: ExtractionRecordView;
  onBack(): void;
  onDelete(): void;
  onAgain(): void;
  onReExtract(category: string): void;
  onDownload(product: { label: string; asset: { url: string; fileName: string } | null }): void;
  onDeleteAsset(assetId: string): void;
  /** 批量删除的勾选（AC-DEL2-2）。 */
  selection: {
    selected: ReadonlySet<string>;
    staleCount: number;
    onToggle(assetId: string): void;
    onClear(): void;
    onDeleteSelected(): void;
    onKeepLatest(): void;
  };
}

/** 记录详情（AC-14-10.2 ~ 10.5）：平面图、本次用的全部原图，以及两类产物卡。 */
function RecordDetail({
  record,
  onBack,
  onDelete,
  onAgain,
  onReExtract,
  onDownload,
  onDeleteAsset,
  selection,
}: RecordDetailProps) {
  return (
    <section className="space-y-4" data-testid="record-detail" data-run-id={record.runId}>
      <div className="flex flex-wrap items-center gap-3 border-b border-line pb-3">
        <span aria-hidden className="h-1.5 w-1.5 rounded-sm bg-positive" />
        <span className="text-footnote text-ink-secondary">
          {COLLECTION_UI_COPY.recordTitle(formatWhen(record.createdAt), record.sourceAssets.length)}
        </span>
        <span className="flex-1" />
        <span data-testid="asset-selection-count" className="text-footnote text-ink-secondary">
          {LIBRARY_COPY.selectedLibraryLabel} {selection.selected.size}{" "}
          {LIBRARY_COPY.itemCountSuffix}
        </span>
        <button
          type="button"
          data-testid="asset-clear-selection"
          disabled={selection.selected.size === 0}
          onClick={selection.onClear}
          className={buttonClass({ variant: "ghost", size: "sm" })}
        >
          {LIBRARY_COPY.clearSelection}
        </button>
        <button
          type="button"
          data-testid="asset-delete-selected"
          disabled={selection.selected.size === 0}
          onClick={selection.onDeleteSelected}
          className={buttonClass({ variant: "danger", size: "sm" })}
        >
          {LIBRARY_COPY.deleteSelectedAction}
        </button>
        <button
          type="button"
          data-testid="asset-keep-latest"
          disabled={selection.staleCount === 0}
          onClick={selection.onKeepLatest}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {LIBRARY_COPY.keepLatestAction}
        </button>
        <button
          type="button"
          data-testid="record-delete"
          disabled={record.active}
          title={record.active ? COLLECTION_UI_COPY.recordDeleteBusy : undefined}
          onClick={onDelete}
          className={buttonClass({ variant: "ghost", size: "sm" })}
        >
          {COLLECTION_UI_COPY.recordDelete}
        </button>
        <button
          type="button"
          data-testid="record-again"
          onClick={onAgain}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {COLLECTION_UI_COPY.recordAgain}
        </button>
        <button
          type="button"
          data-testid="record-back"
          onClick={onBack}
          className={buttonClass({ variant: "ghost", size: "sm" })}
        >
          {COLLECTION_UI_COPY.recordBack}
        </button>
      </div>

      <div className="grid gap-5 lg:grid-cols-[288px_minmax(0,1fr)]">
        <aside className="space-y-4">
          <div className="space-y-1">
            <p className="text-caption text-ink-tertiary">{COLLECTION_UI_COPY.recordFlatLabel}</p>
            <div className="aspect-square overflow-hidden rounded-md border border-line bg-soft">
              {record.flatImageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  data-testid="record-flat"
                  src={record.flatImageUrl}
                  alt={COLLECTION_UI_COPY.recordFlatLabel}
                  className="h-full w-full object-cover"
                />
              ) : (
                <p className="flex h-full items-center justify-center px-4 text-center text-footnote text-ink-tertiary">
                  {COLLECTION_UI_COPY.flatMissing}
                </p>
              )}
            </div>
          </div>
          <div className="space-y-1">
            <p className="text-caption text-ink-tertiary">
              {COLLECTION_UI_COPY.recordSourcesLabel} · {record.sourceAssets.length} 张
            </p>
            <ul className="grid grid-cols-3 gap-1.5">
              {record.sourceAssets.map((asset) => (
                <li key={asset.id} className="aspect-[4/3] overflow-hidden rounded-sm border border-line">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    data-testid="record-source"
                    src={asset.thumbnailUrl}
                    alt={asset.fileName}
                    title={asset.fileName}
                    className="h-full w-full object-cover"
                  />
                </li>
              ))}
            </ul>
          </div>
        </aside>

        <div className="grid gap-5 md:grid-cols-2">
          {record.products.map((product) => (
            <ProductCard
              key={product.category}
              product={product}
              onReExtract={onReExtract}
              onDownload={onDownload}
              onDeleteAsset={onDeleteAsset}
              selected={product.asset ? selection.selected.has(product.asset.id) : false}
              onToggleSelect={product.asset ? selection.onToggle : undefined}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
