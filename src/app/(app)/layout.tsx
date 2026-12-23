import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AppNav } from "@/components/shell/AppNav";
import { MobileTabBar } from "@/components/shell/MobileTabBar";
import { SHELL_COPY } from "@/components/shell/navigation";
import { buttonClass } from "@/components/ui/styles";
import { ToastProvider } from "@/components/ui/Toast";
import { PATHNAME_HEADER } from "@/lib/session-cookie";
import { safeNextPath } from "@/modules/auth/redirect";
import { getCurrentUser } from "@/modules/auth/service";
import { getNavCounts } from "@/modules/dashboard/service";
import { logoutAction } from "./actions";

/**
 * 受保护页面共用的外壳（docs/prd/09-dashboard.md「应用外壳」）：
 * 左侧固定侧栏（品牌、导航、当前用户区）+ 右侧内容区；没有有效会话时退回登录页。
 *
 * - `proxy` 已把原路径写进 `PATHNAME_HEADER`，所以「cookie 过期/被撤销」与「根本没有 cookie」
 *   两条路径都带着同样的 `next`。
 * - 导航与计数来自 `NAV_ITEMS` 与 `GET /api/stats` 的同一份数据（`getNavCounts`），
 *   后续节点新增页面只改 `navigation.ts`，不改这个文件（docs/acceptance.md 第 6 节）。
 * - 窄屏（< 720px）不显示侧栏：顶层导航换成底部标签栏 `MobileTabBar`，
 *   设置与退出登录移到移动端顶栏（MUST 3、AC-14-1.11）；桌面侧栏保持不动。
 * - 新增业务页面放进这个 route group 即可自动受保护。
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();

  if (!user) {
    const requestedPath = (await headers()).get(PATHNAME_HEADER);
    redirect(
      requestedPath
        ? `/login?next=${encodeURIComponent(safeNextPath(requestedPath))}`
        : "/login",
    );
  }

  const counts = await getNavCounts();

  return (
    <ToastProvider>
      <div className="min-h-screen bg-bg">
        {/* 桌面侧栏：<720px 整体隐藏（AC-14-1.11），移动端入口在下面的顶栏与底部标签栏。 */}
        <aside
          aria-label="应用侧栏"
          className="hidden fixed inset-y-0 left-0 z-30 w-60 flex-col border-r border-line bg-panel min-[720px]:flex"
        >
          <div className="flex items-center gap-2 px-3 py-4">
            <span
              aria-hidden
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-accent-strong text-body font-semibold text-on-inverse"
            >
              拾
            </span>
            <span className="text-body font-semibold text-ink">{SHELL_COPY.brandFull}</span>
          </div>

          <AppNav counts={counts} />

          <div className="mt-auto space-y-2 border-t border-line px-3 py-4 text-body">
            <p className="text-caption text-ink-tertiary">{SHELL_COPY.currentUserLabel}</p>
            <p className="truncate font-medium text-ink">{user.name}</p>
            {/* 设置页不在导航项里（AC-14-1.1），从侧栏底部进入。 */}
            <Link
              href="/settings"
              data-testid="nav-settings"
              className="block rounded-sm text-footnote text-ink-secondary underline underline-offset-2 transition-colors hover:text-ink"
            >
              {SHELL_COPY.settingsLink}
            </Link>
            <form action={logoutAction}>
              <button
                type="submit"
                className={buttonClass({ variant: "secondary", size: "sm", className: "w-full" })}
              >
                {SHELL_COPY.logout}
              </button>
            </form>
          </div>
        </aside>

        {/* 移动端顶栏：品牌 + 设置 + 退出登录（<720px 显示，AC-14-1.11 要求这两处仍可达）。 */}
        <header className="flex items-center gap-3 border-b border-line bg-panel px-4 py-2 min-[720px]:hidden">
          <span
            aria-hidden
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm bg-accent-strong text-footnote font-semibold text-on-inverse"
          >
            拾
          </span>
          <span className="text-body font-semibold text-ink">{SHELL_COPY.brandShort}</span>
          <span className="flex-1" />
          <Link
            href="/settings"
            data-testid="mobile-settings"
            className="rounded-sm px-2 py-2.5 text-footnote text-ink-secondary underline underline-offset-2 transition-colors hover:text-ink"
          >
            {SHELL_COPY.settingsShort}
          </Link>
          <form action={logoutAction}>
            <button
              type="submit"
              data-testid="mobile-logout"
              className={buttonClass({ variant: "secondary", size: "sm", className: "min-h-11" })}
            >
              {SHELL_COPY.logoutShort}
            </button>
          </form>
        </header>

        <main className="min-[720px]:ml-60">
          {/*
            宽度由页面自己定，外壳只给统一的内边距：资源夹详情是 1200px（全站唯一例外，
            ADR 0012 第 4 条），其余页面 1024px。放在外壳里的话，客户端路由切换时
            外层布局不会重新渲染，宽度换不过来。
          */}
          {/* 底部留出标签栏的高度，固定栏不会盖住页面最后一段内容。 */}
          <div className="w-full px-4 pb-24 pt-6 min-[720px]:px-6 min-[720px]:py-10">
            {children}
          </div>
        </main>

        <MobileTabBar counts={counts} />
      </div>
    </ToastProvider>
  );
}
