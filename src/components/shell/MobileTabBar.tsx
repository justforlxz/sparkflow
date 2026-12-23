"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_ITEMS, SHELL_COPY, isNavActive, type NavBadgeKey } from "./navigation";
import { NAV_ICON_PATHS } from "./nav-icons";

/**
 * 移动端（< 720px）的顶层导航：底部标签栏（docs/prd/09-dashboard.md MUST 3、AC-14-1.11）。
 *
 * 移动端不显示左侧侧栏（那是桌面范式），顶层导航落在拇指区：
 * - 只有 `NAV_ITEMS` 里的两个入口，图标 + 文字 + 计数徽标；
 * - 当前项由路径判定，`aria-current="page"`，颜色与顶部指示条同时标出；
 * - 每一项至少 56px 高、占满一半宽度，触控目标大于 44px 的最小值。
 *
 * 设置与退出登录不放进标签栏（那会变成四个入口），它们在移动端顶栏里，见 `app/(app)/layout.tsx`。
 */
export interface MobileTabBarProps {
  counts: Record<NavBadgeKey, number>;
}

export function MobileTabBar({ counts }: MobileTabBarProps) {
  const pathname = usePathname() ?? "/";

  return (
    <nav
      aria-label={SHELL_COPY.mobileNavLabel}
      data-testid="mobile-tab-bar"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-panel min-[720px]:hidden"
    >
      {NAV_ITEMS.map((item) => {
        const active = isNavActive(item.href, pathname);
        const count = item.badge ? counts[item.badge] : null;

        return (
          <Link
            key={item.key}
            href={item.href}
            data-testid={`mobile-nav-${item.key}`}
            aria-current={active ? "page" : undefined}
            aria-label={item.label}
            className={[
              "relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 py-1.5 transition-colors",
              active ? "font-medium text-accent-strong" : "text-ink-secondary",
            ].join(" ")}
          >
            {active ? (
              <span aria-hidden className="absolute inset-x-0 top-0 mx-auto h-0.5 w-10 rounded-sm bg-accent-strong" />
            ) : null}
            <svg
              aria-hidden
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.6}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-6 w-6 shrink-0"
            >
              {NAV_ICON_PATHS[item.key]}
            </svg>
            <span className="flex items-center gap-1 text-caption">
              {item.label}
              {count === null ? null : (
                <span
                  data-testid={`mobile-nav-count-${item.key}`}
                  className={[
                    "rounded-sm px-1 text-caption",
                    active ? "bg-accent-strong text-on-inverse" : "bg-soft text-ink-secondary",
                  ].join(" ")}
                >
                  {count}
                </span>
              )}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
