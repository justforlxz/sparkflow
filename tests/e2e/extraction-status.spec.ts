import { readdir } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { loginInBrowser } from "./support/auth";
import {
  cleanupLibraryData,
  createCollection,
  createGateway,
  extractAndWait,
  listLibrary,
  prepareAgents,
  uniqueName,
} from "./support/library";

/**
 * 页头状态口径与提取记录的保留（MKACG-1007 AC-UX-2、ADR 0014 第 3 节）。
 *
 * AC-UX-2：页头状态由**本夹全部运行的格子**推导，不能只看最近一条运行。
 * ADR 0014 第 3 节：资源夹下可以有多次提取记录，按时间倒序保留，可回看、可下载、可删除。
 */

const ALL_CATEGORIES = ["pattern", "texture"];

/**
 * 素材落盘目录，与页面进程解析到同一个位置。
 *
 * Playwright 进程只拿得到 `process.env`，不加载 `src/lib/env.ts`；CI 的 e2e job 也只导出
 * `DATABASE_URL` / `AUTH_SECRET` / `GENERATION_ADAPTER`（`.github/workflows/ci.yml`），
 * 所以直接读 `process.env.UPLOAD_DIR` 会把 `undefined` 交给 `path.join` 而抛 TypeError。
 * 缺省值与 `src/lib/env.ts` 的 `UPLOAD_DIR` 保持一致，两边都以仓库根为相对基准。
 */
function libraryStorageRoot(): string {
  return path.join(path.resolve(process.env.UPLOAD_DIR ?? "./data/uploads"), "library-assets");
}

test.beforeEach(async ({ request }) => {
  await prepareAgents(request);
});

test.afterAll(async ({ request }) => {
  await cleanupLibraryData(request);
});

test("AC-UX-2 只跑了一类时页头不是「已提取」，而是「部分完成」", async ({ page, request }) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-UX-2"), 2);
  // 只跑一类：这次运行的格子是 1/2。
  await extractAndWait(request, collection, { categories: ["pattern"] });

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);

  const cards = page.getByTestId("result-card");
  await expect(cards).toHaveCount(1);
  await expect(cards.nth(0).getByTestId("result-card-count")).toHaveText("1/2");

  // 页头口径：有产物但没齐 →「部分完成」，不再写「已完成」。
  await expect(page.getByTestId("collection-extraction-status")).toHaveText("部分完成");
  const header = page.getByTestId("extraction-run");
  await expect(header).not.toContainText("已完成");
  await expect(header).not.toContainText("已提取");
});

test("AC-UX-2 每格都出图时页头是「已提取」，一格产物都没有时是「待提取」", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const done = await createCollection(request, uniqueName("AC-UX-2-done"), 2);
  await extractAndWait(request, done, { categories: ALL_CATEGORIES });
  const untouched = await createCollection(request, uniqueName("AC-UX-2-idle"), 2);

  await loginInBrowser(page);

  await page.goto(`/collections/${done.id}`);
  await expect(page.getByTestId("collection-extraction-status")).toHaveText("已提取");

  await page.goto(`/collections/${untouched.id}`);
  await expect(page.getByTestId("collection-extraction-status")).toHaveText("待提取");
  await expect(page.getByTestId("extraction-run")).toHaveCount(0);
});

test("ADR 0014 第 3 节 两次提取各留一份记录：卡片与产物都保留，各自的文件都在", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-UX-3"), 2);

  const firstRun = await extractAndWait(request, collection, { categories: ["pattern"] });
  const firstLibrary = await listLibrary(request, collection.id);
  expect(firstLibrary.total).toBe(1);
  const firstAssetId = firstLibrary.groups.find((group) => group.category === "pattern")?.items[0]
    ?.id as string;

  const secondRun = await extractAndWait(request, collection, { categories: ["pattern"] });
  const afterRerun = await listLibrary(request, collection.id);
  expect(afterRerun.total, "两次提取记录各留一份产物").toBe(2);
  const secondAssetId = afterRerun.groups.find((group) => group.category === "pattern")?.items[0]
    ?.id as string;
  expect(secondAssetId).not.toBe(firstAssetId);

  // 两次运行的产物都能取到图：运行记录是这一次提取的存档。
  expect((await request.get(`/api/files/library/${firstAssetId}`)).status()).toBe(200);
  expect((await request.get(`/api/files/library/${secondAssetId}`)).status()).toBe(200);

  // 两次运行的目录里各有：1 张融合平面图（`flat.<ext>`）+ 该类别 1 张产物（ADR 0014 第 2 节）。
  const filesIn = async (runId: string) =>
    await readdir(path.join(libraryStorageRoot(), runId)).catch(() => [] as string[]);
  const firstFiles = await filesIn(firstRun.id);
  expect(firstFiles.filter((name) => name.startsWith("flat.")), "第一次运行留下融合平面图").toHaveLength(1);
  expect(firstFiles, "第一次运行的文件：1 张平面图 + 1 张产物").toHaveLength(2);
  const secondFiles = await filesIn(secondRun.id);
  expect(secondFiles.filter((name) => name.startsWith("flat.")), "第二次运行留下融合平面图").toHaveLength(1);
  expect(secondFiles, "第二次运行的文件：1 张平面图 + 1 张产物").toHaveLength(2);

  // 界面：两次运行两张卡，每张 1/2，页头是「部分完成」。
  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);
  const results = page.getByTestId("column-results");
  await expect(results.getByTestId("result-card")).toHaveCount(2);
  await expect(results.getByTestId("image-thumbnail")).toHaveCount(2);
  await expect(page.getByText("素材库 2 条")).toBeVisible();
  await expect(page.getByTestId("collection-extraction-status")).toHaveText("部分完成");
});
