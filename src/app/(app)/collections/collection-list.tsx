"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { EmptyState } from "@/components/ui/EmptyState";
import { buttonClass, INPUT_CLASS, SELECT_CLASS } from "@/components/ui/styles";
import { COLLECTION_STATUS_LABELS } from "@/modules/media-collection/constants";
import type { CollectionSummaryView } from "@/modules/media-collection/service";
import { COLLECTION_UI_COPY } from "@/modules/media-collection/ui";
import { CollectionDialog } from "./collection-dialog";

/**
 * 资源夹列表（AC-14-1.3 ~ 1.10）：搜索、排序、每页 12 个的分页。
 *
 * 分页在浏览器里做：资源夹总数是几十条量级，服务端一次取全量（`listAllCollections`），
 * 搜索与排序立刻生效、不刷新页面，页码文案与边界禁用态也就只有一处口径。
 *
 * 页码文案固定「第 1–12 个，共 N 个 · 第 1 / M 页」；总数不超过一页时整条翻页条不渲染。
 */
const PAGE_SIZE = 12;

type SortKey = "recent" | "name" | "count";

export interface CollectionListProps {
  collections: CollectionSummaryView[];
}

function byRecent(a: CollectionSummaryView, b: CollectionSummaryView): number {
  return b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, "zh");
}

export function CollectionList({ collections }: CollectionListProps) {
  const [keyword, setKeyword] = useState("");
  const [sort, setSort] = useState<SortKey>("recent");
  const [page, setPage] = useState(1);
  const [jump, setJump] = useState("1");

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    const matched = query
      ? collections.filter((item) => item.name.toLowerCase().includes(query))
      : collections.slice();
    if (sort === "name") matched.sort((a, b) => a.name.localeCompare(b.name, "zh"));
    else if (sort === "count") matched.sort((a, b) => b.assetCount - a.assetCount || byRecent(a, b));
    else matched.sort(byRecent);
    return matched;
  }, [collections, keyword, sort]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(Math.max(1, page), pages);
  const from = (current - 1) * PAGE_SIZE;
  const visible = filtered.slice(from, from + PAGE_SIZE);
  const isFiltered = keyword.trim().length > 0;

  function goTo(next: number): void {
    const clamped = Math.min(Math.max(1, next), pages);
    setPage(clamped);
    setJump(String(clamped));
  }

  return (
    <section className="mx-auto w-full max-w-6xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-title font-semibold text-ink">{COLLECTION_UI_COPY.listTitle}</h1>
          <p className="text-body text-ink-secondary">{COLLECTION_UI_COPY.listSubtitle}</p>
        </div>
        <CollectionDialog mode="create" />
      </div>

      <div className="flex flex-wrap items-center gap-3 border-b border-line pb-3">
        <label className="flex min-w-56 flex-1 items-center sm:max-w-72">
          <span className="sr-only">{COLLECTION_UI_COPY.searchPlaceholder}</span>
          <input
            type="search"
            data-testid="collection-search"
            value={keyword}
            onChange={(event) => {
              setKeyword(event.target.value);
              goTo(1);
            }}
            placeholder={COLLECTION_UI_COPY.searchPlaceholder}
            className={INPUT_CLASS}
          />
        </label>
        <span data-testid="collection-total" className="text-footnote text-ink-tertiary">
          {isFiltered
            ? COLLECTION_UI_COPY.matchCount(filtered.length, collections.length)
            : COLLECTION_UI_COPY.totalCount(collections.length)}
        </span>
        <span className="flex-1" />
        <label className="sr-only" htmlFor="collection-sort">
          {COLLECTION_UI_COPY.sortLabel}
        </label>
        <select
          id="collection-sort"
          data-testid="collection-sort"
          value={sort}
          onChange={(event) => {
            setSort(event.target.value as SortKey);
            goTo(1);
          }}
          className={`${SELECT_CLASS} w-40`}
        >
          <option value="recent">{COLLECTION_UI_COPY.sortRecent}</option>
          <option value="name">{COLLECTION_UI_COPY.sortName}</option>
          <option value="count">{COLLECTION_UI_COPY.sortCount}</option>
        </select>
      </div>

      {collections.length === 0 ? (
        <EmptyState message={COLLECTION_UI_COPY.emptyList} hint={COLLECTION_UI_COPY.emptyListHint} />
      ) : filtered.length === 0 ? (
        <EmptyState
          message={COLLECTION_UI_COPY.emptySearch(keyword.trim())}
          hint={COLLECTION_UI_COPY.emptySearchHint(collections.length)}
        />
      ) : (
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((collection) => (
            <li key={collection.id}>
              <Link
                href={`/collections/${collection.id}`}
                data-testid="collection-card"
                data-collection-id={collection.id}
                className="group block overflow-hidden rounded-lg border border-line bg-panel shadow-panel transition-colors hover:border-line-strong"
              >
                {collection.coverUrl ? (
                  // 鉴权路由读取原图缩略图，不走 Next 图片优化器。
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={collection.coverUrl}
                    alt={collection.name}
                    className="h-36 w-full object-cover"
                  />
                ) : (
                  <div className="flex h-36 items-center justify-center bg-soft text-footnote text-ink-tertiary">
                    {COLLECTION_UI_COPY.emptyAssets}
                  </div>
                )}
                <div className="space-y-1 border-t border-line p-3">
                  <p className="truncate text-body font-medium text-ink">{collection.name}</p>
                  <p className="text-footnote text-ink-tertiary">
                    {collection.assetCount} 张照片 · {COLLECTION_STATUS_LABELS[collection.status]}
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {filtered.length > PAGE_SIZE ? (
        <div
          data-testid="collection-pager"
          className="flex flex-wrap items-center justify-center gap-3 border-t border-line pt-4"
        >
          <button
            type="button"
            data-testid="collection-prev"
            disabled={current === 1}
            onClick={() => goTo(current - 1)}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {COLLECTION_UI_COPY.prevPage}
          </button>
          <span data-testid="collection-page-info" className="text-footnote text-ink-tertiary">
            {COLLECTION_UI_COPY.pageInfo(
              from + 1,
              from + visible.length,
              filtered.length,
              current,
              pages,
            )}
          </span>
          <label className="sr-only" htmlFor="collection-jump">
            {COLLECTION_UI_COPY.jumpLabel}
          </label>
          <input
            id="collection-jump"
            data-testid="collection-jump"
            type="number"
            min={1}
            max={pages}
            value={jump}
            onChange={(event) => setJump(event.target.value)}
            onBlur={() => goTo(Number.parseInt(jump, 10) || 1)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                goTo(Number.parseInt(jump, 10) || 1);
              }
            }}
            className={`${INPUT_CLASS} w-16 text-center`}
          />
          <button
            type="button"
            data-testid="collection-next"
            disabled={current === pages}
            onClick={() => goTo(current + 1)}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {COLLECTION_UI_COPY.nextPage}
          </button>
        </div>
      ) : null}
    </section>
  );
}
