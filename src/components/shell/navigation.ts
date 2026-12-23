/**
 * 侧栏导航的唯一登记表（docs/prd/09-dashboard.md MUST 1、MUST 2）。
 *
 * 新增页面时在这里加一项，外壳与「当前项高亮」自动跟上（docs/acceptance.md 第 6 节：
 * 后续节点新增页面走数据驱动注册，不再改 `src/app/(app)/layout.tsx`）。
 *
 * `badge` 指向 `GET /api/stats` 返回的哪一项计数；没有计数的项为 `null`。
 *
 * ADR 0014 之后侧栏只留两个入口：资源库（总资源库照片池）与资源夹（一次提取的单位）。
 * 「设置」不在导航里，从侧栏底部的文字链接进入（AC-14-1.1：`.side` 内导航项恰好 2 个）。
 */
export type NavKey = "library" | "collections";

/** 侧栏计数取自统计接口的这两个字段（docs/prd/09 MUST 2、AC-14-1.2）。 */
export type NavBadgeKey = "pool" | "collections";

export interface NavItem {
  key: NavKey;
  href: string;
  label: string;
  badge: NavBadgeKey | null;
}

export const NAV_ITEMS: readonly NavItem[] = [
  // 「资源库」显示总资源库里的照片数（AC-14-1.2 的同一口径）。
  { key: "library", href: "/", label: "资源库", badge: "pool" },
  // 「资源夹」显示资源夹总数：必须与列表页的「共 N 个」一致（AC-14-1.2）。
  { key: "collections", href: "/collections", label: "资源夹", badge: "collections" },
];

export const SHELL_COPY = {
  brandFull: "拾光 · AI 内容工坊",
  brandShort: "拾光",
  navLabel: "主导航",
  /** 移动端底部标签栏的无障碍名称（<720px 时它是唯一的顶层导航）。 */
  mobileNavLabel: "移动端主导航",
  logout: "退出登录",
  logoutShort: "退出",
  currentUserLabel: "当前用户",
  /** 侧栏底部的设置入口：不在导航项里（AC-14-1.1），但页面仍然可达。 */
  settingsLink: "模型与 Agent 设置",
  /** 移动端顶栏只有一行，设置入口用短文案（AC-14-1.11）。 */
  settingsShort: "设置",
} as const;

/** 当前路径是否属于该导航项。`/` 只匹配自己，其余匹配自身与子路径。 */
export function isNavActive(href: string, pathname: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}
