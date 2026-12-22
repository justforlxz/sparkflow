"use client";

import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { fetchJson } from "@/components/api";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { buttonClass, INPUT_CLASS, SELECT_CLASS } from "@/components/ui/styles";
import { useToast } from "@/components/ui/Toast";
import type { CollectionSummaryView, PoolAssetView } from "@/modules/media-collection/service";
import { POOL_COPY } from "@/modules/media-collection/ui";

/**
 * 资源库（总资源库照片池）：全部照片的网格、搜索、上传，以及「选中几张加入资源夹」。
 *
 * 照片属于总资源库（ADR 0012 第 1 条）：加入资源夹只建关联，不复制文件，
 * 因此这里没有「移动」语义，只有「加入」。
 *
 * 选中托盘是底部浮层（原型 `#bulk-tray`）：没有选中时 `opacity:0` 且 `pointer-events:none`，
 * 选中后才浮起来 —— 验收时要断言按钮真的可见（AC-14 界面提醒）。
 */
export interface LibraryPoolProps {
  initialAssets: PoolAssetView[];
  collections: CollectionSummaryView[];
}

export function LibraryPool({ initialAssets, collections }: LibraryPoolProps) {
  const router = useRouter();
  const toast = useToast();
  const [keyword, setKeyword] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const matched = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    if (!query) return initialAssets;
    return initialAssets.filter((asset) => asset.fileName.toLowerCase().includes(query));
  }, [initialAssets, keyword]);

  const targetId = target || collections[0]?.id || "";

  function toggle(assetId: string): void {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(assetId)) next.delete(assetId);
      else next.add(assetId);
      return next;
    });
  }

  async function upload(files: FileList | null): Promise<void> {
    if (!files || files.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      [...files].forEach((file, index) => form.append(`images-${index}`, file));
      const created = await fetchJson<PoolAssetView[]>("/api/library/assets", {
        method: "POST",
        body: form,
      });
      toast.show(POOL_COPY.uploadToast(created.length), { tone: "success" });
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : POOL_COPY.uploadFailed);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function addToCollection(): Promise<void> {
    const collection = collections.find((item) => item.id === targetId);
    if (!collection || selected.size === 0) return;
    setBusy(true);
    setError(null);
    try {
      await fetchJson(`/api/collections/${collection.id}/assets`, {
        method: "POST",
        body: JSON.stringify({ assetIds: [...selected] }),
      });
      toast.show(POOL_COPY.addedToast(collection.name, selected.size), { tone: "success" });
      setSelected(new Set());
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : POOL_COPY.addFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto w-full max-w-6xl space-y-5">
      <div className="space-y-1">
        <h1 className="text-title font-semibold text-ink">{POOL_COPY.title}</h1>
        <p className="text-body text-ink-secondary">{POOL_COPY.subtitle}</p>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-b border-line pb-3">
        <label className="flex min-w-56 flex-1 items-center gap-2 sm:max-w-72">
          <span className="sr-only">{POOL_COPY.searchPlaceholder}</span>
          <input
            type="search"
            data-testid="pool-search"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder={POOL_COPY.searchPlaceholder}
            className={INPUT_CLASS}
          />
        </label>
        <span data-testid="pool-count" className="text-footnote text-ink-tertiary">
          {POOL_COPY.count(initialAssets.length, keyword.trim() ? matched.length : null)}
        </span>
        <span className="flex-1" />
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          data-testid="pool-upload-input"
          className="sr-only"
          onChange={(event) => void upload(event.target.files)}
        />
        <button
          type="button"
          data-testid="pool-upload"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {POOL_COPY.uploadAction}
        </button>
      </div>

      {error ? <ErrorState message={error} /> : null}

      {initialAssets.length === 0 ? (
        <EmptyState message={POOL_COPY.emptyPool} hint={POOL_COPY.emptyPoolHint} />
      ) : matched.length === 0 ? (
        <EmptyState
          message={POOL_COPY.emptySearch(keyword.trim())}
          hint={POOL_COPY.emptySearchHint(initialAssets.length)}
        />
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {matched.map((asset) => {
            const picked = selected.has(asset.id);
            return (
              <li key={asset.id}>
                <button
                  type="button"
                  data-testid="pool-photo"
                  data-asset-id={asset.id}
                  aria-pressed={picked}
                  aria-label={POOL_COPY.selectPhotoLabel(asset.fileName)}
                  onClick={() => toggle(asset.id)}
                  className={[
                    "group relative block aspect-[4/3] w-full overflow-hidden rounded-md border bg-panel text-left transition-colors",
                    picked ? "border-accent-strong" : "border-line hover:border-line-strong",
                  ].join(" ")}
                >
                  {/* 鉴权路由读取缩略图，不走 Next 图片优化器。 */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={asset.thumbnailUrl}
                    alt={asset.fileName}
                    className="absolute inset-0 h-full w-full object-cover"
                  />
                  {picked ? (
                    <span
                      data-testid="pool-tick"
                      className="absolute left-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-sm bg-accent-strong text-caption font-semibold text-on-inverse"
                    >
                      ✓
                    </span>
                  ) : null}
                  {asset.collectionNames.length > 0 ? (
                    <span className="absolute right-1.5 top-1.5 max-w-[62%] truncate rounded-sm bg-panel/90 px-1.5 py-0.5 text-caption text-ink-secondary">
                      {asset.collectionNames.join(" · ")}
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

      <div
        data-testid="pool-tray"
        data-visible={selected.size > 0}
        className={[
          "flex flex-wrap items-center gap-3 rounded-lg border border-line-strong bg-panel px-4 py-2.5 shadow-panel transition-opacity",
          selected.size > 0 ? "opacity-100" : "pointer-events-none opacity-0",
        ].join(" ")}
      >
        <span className="text-body text-ink-secondary">
          {POOL_COPY.selectedCount(selected.size)}
        </span>
        <span className="border-l border-line pl-3 text-footnote text-ink-tertiary">
          {POOL_COPY.trayNote}
        </span>
        <span className="flex-1" />
        {collections.length === 0 ? (
          <span className="text-footnote text-ink-tertiary">{POOL_COPY.noCollections}</span>
        ) : (
          <>
            <label className="sr-only" htmlFor="pool-target">
              {POOL_COPY.collectionSelectLabel}
            </label>
            <select
              id="pool-target"
              data-testid="pool-target"
              value={targetId}
              onChange={(event) => setTarget(event.target.value)}
              className={`${SELECT_CLASS} w-48`}
            >
              {collections.map((collection) => (
                <option key={collection.id} value={collection.id}>
                  {collection.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="pool-add"
              disabled={busy || selected.size === 0}
              onClick={() => void addToCollection()}
              className={buttonClass({ variant: "primary", size: "sm" })}
            >
              {POOL_COPY.addToCollection}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
