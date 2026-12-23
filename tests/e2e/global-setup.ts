import pg from "pg";

/**
 * 预热 dev server：登录页与首页首次编译较慢，编译完成时 Next 的 HMR 客户端会整页刷新一次。
 * 这恰好与 bootstrap 第一条用例的「注册」点击竞争时，点击会被页面的重新加载打断，
 * 看起来像「点了没反应」（曾经误报为注册失败）。这里先访问一次把首页与登录页编译出来。
 *
 * webServer 与 globalSetup 的先后顺序不保证，因此带重试。
 */
async function warmUp(): Promise<void> {
  const port = Number(process.env.E2E_PORT ?? 3100);
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  // 每条路径连续两次 200/302 才算编译稳定：第一次把路由编译出来，
  // 编译完成的瞬间 Next 还会再推一次 HMR 更新，刚连上的浏览器可能整页刷新一次。
  for (const path of ["/api/health", "/login", "/login"]) {
    const url = `http://127.0.0.1:${port}${path}`;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      try {
        const response = await fetch(url, { redirect: "manual" });
        if (response.ok || response.status === 302) {
          await sleep(1500);
          const again = await fetch(url, { redirect: "manual" });
          if (again.ok || again.status === 302) break;
        }
      } catch {
        // 服务还没起来：等一会儿再试。
      }
      await sleep(1000);
    }
  }
}

/**
 * e2e 前置：清空账号与会话，让「首次注册」用例在空库上运行；
 * 并把图片提取 Agent 的网关绑定清空，让每条链路都从「未配置」的默认状态开始。
 *
 * 绑定在这一步清而不是用例内部：用例可能把 Agent 绑到随后被删掉的网关上，
 * 统一在这里回到「未绑定」比每条用例各写一份复原逻辑更稳。
 * 只对 DATABASE_URL 指向的库生效；CI 与本地 e2e 都指向测试库。
 */
export default async function setup(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("e2e 需要 DATABASE_URL");

  await warmUp();

  const pool = new pg.Pool({ connectionString });
  try {
    await pool.query('DELETE FROM "session"');
    await pool.query('DELETE FROM "user"');
    await pool.query('UPDATE "agent_config" SET "gateway_id" = NULL, "gateway_model_id" = NULL');
  } finally {
    await pool.end();
  }
}
