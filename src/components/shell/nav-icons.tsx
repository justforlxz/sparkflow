import type { ReactNode } from "react";
import type { NavKey } from "./navigation";

/**
 * 顶层导航的图标（内联 SVG，不引图标库 —— docs/design/components.md 第 10 节）。
 *
 * 桌面侧栏（`AppNav`）与移动端底部标签栏（`MobileTabBar`）共用这一份，
 * 两处画出来的图形必须一致。
 */
export const NAV_ICON_PATHS: Record<NavKey, ReactNode> = {
  library: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="m6 16 4-4.5 3 3 2.5-2.5L20 16" />
      <circle cx="9" cy="9" r="1.2" />
    </>
  ),
  collections: <path d="M4 6.5h6l2 2.5h8V19H4V6.5Z" />,
};
