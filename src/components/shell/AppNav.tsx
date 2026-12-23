"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_ITEMS, SHELL_COPY, isNavActive, type NavBadgeKey } from "./navigation";
import { NAV_ICON_PATHS } from "./nav-icons";

/**
 * 桌面侧栏导航（docs/prd/09-dashboard.md MUST 1–2）。
 *
 * 1. 当前项由路径判定并高亮，不靠页面各自传状态。
 * 2. 计数来自 `GET /api/stats`（服务端页面同一份数据），不在组件里算。
 * 3. 只服务 ≥720px 的桌面侧栏：<720px 时侧栏整体不显示，顶层导航换成底部的
 *    `MobileTabBar`（MUST 3、AC-14-1.11），所以这里不再有「窄屏只留图标」的分支。
 */

export interface AppNavProps {
  counts: Record<NavBadgeKey, number>;
}

export function AppNav({ counts }: AppNavProps) {
  const pathname = usePathname() ?? "/";

  return (
    <nav aria-label={SHELL_COPY.navLabel} className="flex w-full flex-col gap-1 px-2">
      {NAV_ITEMS.map((item) => {
        const active = isNavActive(item.href, pathname);
        const count = item.badge ? counts[item.badge] : null;

        return (
          <Link
            key={item.key}
            href={item.href}
            aria-label={item.label}
            aria-current={active ? "page" : undefined}
            data-testid={`nav-${item.key}`}
            className={[
              "flex min-h-10 items-center gap-3 rounded-md px-2.5 text-body transition-colors",
              active
                ? "bg-accent-strong font-medium text-on-inverse"
                : "text-ink-secondary hover:bg-soft hover:text-ink",
            ].join(" ")}
          >
            <svg
              aria-hidden
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.6}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-5 w-5 shrink-0"
            >
              {NAV_ICON_PATHS[item.key]}
            </svg>
            <span>{item.label}</span>
            {count === null ? null : (
              <span
                data-testid={`nav-count-${item.key}`}
                className={[
                  "ml-auto rounded-sm px-1.5 py-0.5 text-caption",
                  active ? "bg-on-inverse/20 text-on-inverse" : "bg-soft text-ink-secondary",
                ].join(" ")}
              >
                {count}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
