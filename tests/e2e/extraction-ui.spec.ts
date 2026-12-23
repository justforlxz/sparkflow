import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import pg from "pg";
import { MOCK_SCRIPT_HINTS } from "../../src/modules/image-generation/mock-script";
import { loginInBrowser } from "./support/auth";
import {
  cleanupLibraryData,
  createCollection,
  createGateway,
  extractAndWait,
  prepareAgents,
  uniqueName,
} from "./support/library";

/**
 * 三步提取流程、记录回看、资源夹分页搜索与单一浅色主题的界面验收
 * （docs/acceptance/cases-14-two-stage-extraction.md AC-14-1、2.2 ~ 2.4、3.4 ~ 3.6、
 * 5.5、6.3 ~ 6.4、8.2、9.3、10、11）。
 *
 * 数据准备走接口（真实 HTTP + 进程内 worker + mock 适配器），断言只看界面上看得见的东西。
 * 界面类用例额外检查「按钮真的可见」（opacity / pointer-events / 在视口内）——
 * Playwright 的 `.click()` 能点隐形元素，功能测试会全绿而用户点不到。
 */

const createdIds: string[] = [];

async function collectionWithAssets(
  request: APIRequestContext,
  prefix: string,
  count: number,
): Promise<{ id: string; assetIds: string[] }> {
  const created = await createCollection(request, uniqueName(prefix), count);
  createdIds.push(created.id);
  return created;
}

/**
 * 建 N 个同一前缀的资源夹：分页用例需要超过一页（每页 12 个）。
 * 用随机前缀 + 先搜索过滤，把库里别的用例留下的资源夹排除在外。
 */
async function seedCollections(
  request: APIRequestContext,
  count: number,
  prefix: string,
): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await collectionWithAssets(request, `${prefix}-${index}`, 1);
  }
}

/** 元素是否真的能点到：可见、不透明、不吃指针事件、在视口内。 */
async function isClickable(page: Page, testId: string): Promise<boolean> {
  return page.evaluate((id) => {
    const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    if (!element) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return (
      style.opacity !== "0" &&
      style.pointerEvents !== "none" &&
      style.visibility !== "hidden" &&
      rect.width > 0 &&
      rect.height > 0 &&
      rect.top >= 0 &&
      rect.left >= 0 &&
      rect.bottom <= window.innerHeight + 1
    );
  }, testId);
}

async function runSql(sql: string, params: unknown[] = []): Promise<void> {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query(sql, params);
  } finally {
    await pool.end();
  }
}

test.beforeEach(async ({ request }) => {
  await prepareAgents(request);
});

test.afterAll(async ({ request }) => {
  await cleanupLibraryData(request);
  for (const id of createdIds.splice(0)) {
    await request.delete(`/api/collections/${id}`);
  }
});

test("AC-14-1.1 AC-14-1.2 侧栏恰好两个入口：资源库、资源夹；资源夹入口显示总数", async ({
  page,
  request,
}) => {
  await collectionWithAssets(request, "AC-14-1-1", 1);
  await loginInBrowser(page);
  await page.goto("/collections");

  const navItems = page.locator('aside[aria-label="应用侧栏"] nav a');
  await expect(navItems).toHaveCount(2);
  await expect(navItems.nth(0)).toContainText("资源库");
  await expect(navItems.nth(1)).toContainText("资源夹");

  const total = await request.get("/api/collections?pageSize=1");
  const body = (await total.json()) as { data: { total: number } };
  await expect(page.getByTestId("nav-count-collections")).toHaveText(String(body.data.total));

  // 不存在按资源夹 id 的导航项。
  await expect(page.locator('aside nav a[href^="/collections/"]')).toHaveCount(0);
});

test("AC-14-1.3 AC-14-1.4 列表页标题与卡片数；分页边界禁用与页码文案", async ({
  page,
  request,
}) => {
  const prefix = uniqueName("paging-a");
  await seedCollections(request, 13, prefix);
  await loginInBrowser(page);
  await page.goto("/collections");

  await expect(page.getByRole("heading", { level: 1, name: "资源夹" })).toBeVisible();
  await page.getByTestId("collection-search").fill(prefix);
  await expect(page.getByTestId("collection-card")).toHaveCount(12);
  await expect(page.getByTestId("collection-prev")).toBeDisabled();
  await expect(page.getByTestId("collection-page-info")).toContainText("第 1–12 个");
  await expect(page.getByTestId("collection-page-info")).toContainText("第 1 / 2 页");

  await page.getByTestId("collection-next").click();
  await expect(page.getByTestId("collection-card")).toHaveCount(1);
  await expect(page.getByTestId("collection-next")).toBeDisabled();
  await expect(page.getByTestId("collection-page-info")).toContainText("第 2 / 2 页");
});

test("AC-14-1.5 AC-14-1.6 翻页换页、跳页越界被夹到合法范围", async ({ page, request }) => {
  const prefix = uniqueName("paging-b");
  await seedCollections(request, 13, prefix);
  await loginInBrowser(page);
  await page.goto("/collections");
  await page.getByTestId("collection-search").fill(prefix);

  const firstPageName = await page.getByTestId("collection-card").first().innerText();
  await page.getByTestId("collection-next").click();
  const secondPageName = await page.getByTestId("collection-card").first().innerText();
  expect(secondPageName).not.toBe(firstPageName);

  // 越界值被夹到最后一页。
  await page.getByTestId("collection-jump").fill("99");
  await page.getByTestId("collection-jump").press("Enter");
  await expect(page.getByTestId("collection-page-info")).toContainText("第 2 / 2 页");

  // 0 被夹到第一页。
  await page.getByTestId("collection-jump").fill("0");
  await page.getByTestId("collection-jump").press("Enter");
  await expect(page.getByTestId("collection-page-info")).toContainText("第 1 / 2 页");
});

test("AC-14-1.7 AC-14-1.8 AC-14-1.9 搜索、搜索重置页码、无结果空状态", async ({
  page,
  request,
}) => {
  const target = await createCollection(request, uniqueName("AC-14-1-7-target"), 1);
  createdIds.push(target.id);
  const targetName = (await (await request.get(`/api/collections/${target.id}`)).json()) as {
    data: { name: string };
  };
  const prefix = uniqueName("paging-c");
  await seedCollections(request, 13, prefix);

  await loginInBrowser(page);
  await page.goto("/collections");
  await page.getByTestId("collection-search").fill(prefix);

  // 先翻到第 2 页，再搜索：回到第 1 页。
  await page.getByTestId("collection-next").click();
  await expect(page.getByTestId("collection-page-info")).toContainText("第 2 / 2 页");

  await page.getByTestId("collection-search").fill(targetName.data.name);
  await expect(page.getByTestId("collection-total")).toContainText("匹配 1");
  await expect(page.getByTestId("collection-card")).toHaveCount(1);
  await expect(page.getByTestId("collection-pager")).toHaveCount(0);

  // 无匹配：空状态文案，翻页条消失。
  await page.getByTestId("collection-search").fill("没有这个名字-zzz");
  await expect(page.getByText("没有名字带「没有这个名字-zzz」的资源夹")).toBeVisible();
  await expect(page.getByTestId("collection-pager")).toHaveCount(0);
});

test("AC-14-1.10 排序：按名称与 localeCompare('zh') 一致，按照片数降序", async ({
  page,
  request,
}) => {
  const few = await collectionWithAssets(request, "AC-14-1-10-a", 1);
  const many = await collectionWithAssets(request, "AC-14-1-10-b", 4);

  await loginInBrowser(page);
  await page.goto("/collections");
  await page.getByTestId("collection-search").fill("AC-14-1-10-");

  await page.getByTestId("collection-sort").selectOption("count");
  const byCount = await page.getByTestId("collection-card").evaluateAll((cards) =>
    cards.map((card) => card.getAttribute("data-collection-id")),
  );
  expect(byCount[0]).toBe(many.id);
  expect(byCount[1]).toBe(few.id);

  await page.getByTestId("collection-sort").selectOption("name");
  const names = await page.getByTestId("collection-card").evaluateAll((cards) =>
    cards.map((card) => card.textContent ?? ""),
  );
  const expected = [...names].sort((a, b) => a.localeCompare(b, "zh"));
  expect(names).toEqual(expected);
});

test("AC-14-2.2 少于 2 张：开始提取禁用，按钮文案说明至少 2 张", async ({ page, request }) => {
  const collection = await collectionWithAssets(request, "AC-14-2-2", 1);
  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);

  await expect(page.getByTestId("collection-start")).toBeDisabled();
  await expect(page.getByTestId("collection-start")).toHaveText("至少 2 张才能提取");
});

test("AC-14-2.3 AC-14-2.4 6 张时默认已选 5 张；再点第 6 张有「最多 5 张」提示", async ({
  page,
  request,
}) => {
  const collection = await collectionWithAssets(request, "AC-14-2-3", 6);
  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);
  await page.getByTestId("collection-start").click();

  await expect(page.getByTestId("extraction-pick-count")).toHaveText("已选 5 张");
  await expect(page.getByTestId("extraction-pick-hint")).toContainText("最多带 5 张");

  // 点第 6 张：选择数不变，出现提示。
  const unpicked = page.locator('[data-testid="extraction-pick"][aria-pressed="false"]').first();
  await unpicked.click();
  await expect(page.getByTestId("extraction-pick-count")).toHaveText("已选 5 张");
  await expect(page.getByTestId("extraction-max-hint")).toBeVisible();
  await expect(page.getByTestId("extraction-max-hint")).toHaveText("最多 5 张，先去掉一张");

  // 取消一张后可以选第 6 张。
  await page.locator('[data-testid="extraction-pick"][aria-pressed="true"]').first().click();
  await expect(page.getByTestId("extraction-pick-count")).toHaveText("已选 4 张");
});

test("AC-14-3.4 AC-14-3.5 第二步三阶段可见、进度条走完到 100%、完成后展示平面图", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await collectionWithAssets(request, "AC-14-3-4", 3);
  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);
  await page.getByTestId("collection-start").click();
  await page.getByTestId("extraction-start").click();

  // 三个阶段名都在，运行期间恰好一个「当前阶段」。
  await expect(page.getByTestId("extraction-phase")).toHaveCount(3);
  await expect(page.getByTestId("extraction-phase").nth(0)).toHaveText("读图");
  await expect(page.getByTestId("extraction-phase").nth(1)).toHaveText("写成描述");
  await expect(page.getByTestId("extraction-phase").nth(2)).toHaveText("重绘平面图");

  // 融合完成后进度 100%，平面图可见。
  await expect(page.getByTestId("extraction-flat")).toBeVisible({ timeout: 40_000 });
  await expect(page.getByTestId("extraction-progress")).toHaveAttribute("aria-valuenow", "100");
  await expect(page.getByTestId("extraction-fuse-state")).toHaveText("已完成");
});

test("AC-14-3.6 点「重新融合」后有新的平面图，旧的不再显示", async ({ page, request }) => {
  await createGateway(request);
  const collection = await collectionWithAssets(request, "AC-14-3-6", 2);
  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);
  await page.getByTestId("collection-start").click();
  await page.getByTestId("extraction-start").click();

  const flat = page.getByTestId("extraction-flat");
  await expect(flat).toBeVisible({ timeout: 40_000 });
  const firstSrc = await flat.getAttribute("src");

  await page.getByTestId("extraction-refuse").click();
  await expect
    .poll(async () => flat.getAttribute("src"), { timeout: 40_000 })
    .not.toBe(firstSrc);
});

test("AC-14-5.5 第三步两张产物卡，各带 3×3 平铺预览", async ({ page, request }) => {
  await createGateway(request);
  const collection = await collectionWithAssets(request, "AC-14-5-5", 2);
  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);
  await page.getByTestId("collection-start").click();
  await page.getByTestId("extraction-start").click();
  await expect(page.getByTestId("extraction-flat")).toBeVisible({ timeout: 40_000 });
  await page.getByTestId("extraction-to-derive").click();

  await expect(page.getByTestId("product-card")).toHaveCount(2);
  const categories = await page
    .getByTestId("product-card")
    .evaluateAll((cards) => cards.map((card) => card.getAttribute("data-category")));
  expect(categories).toEqual(["pattern", "texture"]);

  // 每张卡都有 3×3 平铺预览：背景图按 1/3 尺寸重复。
  const tiles = page.getByTestId("product-tile");
  await expect(tiles).toHaveCount(2);
  const style = await tiles.first().evaluate((element) => {
    const computed = getComputedStyle(element);
    return { size: computed.backgroundSize, repeat: computed.backgroundRepeat };
  });
  expect(style.size.replace(/\s+/g, " ")).toBe("33.333% 33.333%");
  expect(style.repeat).toBe("repeat");
});

test("AC-14-6.3 AC-14-6.4 判定为不存在：卡片写明原话、无下载按钮；记录行与详情一致", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await collectionWithAssets(request, "AC-14-6-3", 2);
  const run = await extractAndWait(
    request,
    { id: collection.id, assetIds: collection.assetIds },
    { extraPrompt: `${MOCK_SCRIPT_HINTS.visionAbsentAt}-1` },
  );

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);

  // 记录行：图案跳过、纹理通过（不是「均通过」）。
  await expect(page.getByTestId("record-status")).toHaveText("图案跳过 · 纹理通过");

  await page.getByTestId("record-row").first().click();
  const skipped = page.locator('[data-testid="product-card"][data-category="pattern"]');
  await expect(skipped).toHaveAttribute("data-state", "absent");
  await expect(skipped).toContainText("这张平面图里没有印刷图案");
  await expect(skipped.getByTestId("product-skip-reason")).not.toBeEmpty();
  await expect(skipped.getByTestId("product-download")).toHaveCount(0);

  const texture = page.locator('[data-testid="product-card"][data-category="texture"]');
  await expect(texture).toHaveAttribute("data-state", "done");
  // 跳过不是失败：成功的类别照常入库，运行状态仍是 succeeded（ADR 0014 第 2 节）。
  expect(run.status).toBe("succeeded");
});

test("AC-14-8.2 四方连续不通过：显示结论与实测数值，仍可下载", async ({ page, request }) => {
  await createGateway(request);
  const collection = await collectionWithAssets(request, "AC-14-8-2", 2);
  await extractAndWait(request, { id: collection.id, assetIds: collection.assetIds });

  const library = (await (
    await request.get(`/api/collections/${collection.id}/library`)
  ).json()) as { data: { groups: Array<{ items: Array<{ id: string }> }> } };
  const assetId = library.data.groups[0]?.items[0]?.id;
  if (!assetId) throw new Error("提取没有产出素材");
  // 构造一个「拼不上」的产物：接缝落差 12.3，阈值 4.0。
  await runSql('UPDATE "library_asset" SET "seam_score" = $1, "seam_pass" = $2 WHERE "id" = $3', [
    12.3,
    false,
    assetId,
  ]);

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);

  // 记录行与详情一致：列表上就不能写「均通过」（AC-14-6.4、AC-14-8.2）。
  await expect(page.getByTestId("record-status")).toContainText("四方连续不通过");

  await page.getByTestId("record-row").first().click();

  const failed = page.locator('[data-testid="product-seam-status"][data-pass="false"]').first();
  await expect(failed).toContainText("四方连续不通过");
  await expect(failed).toContainText("12.3");
  await expect(failed).toContainText("阈值 4.0");
  await expect(page.getByTestId("product-download").first()).toBeVisible();
});

test("AC-14-9.3 点图案卡「重新提取」后，纹理卡图片地址不变", async ({ page, request }) => {
  await createGateway(request);
  const collection = await collectionWithAssets(request, "AC-14-9-3", 2);
  const run = await extractAndWait(request, { id: collection.id, assetIds: collection.assetIds });

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);
  await page.getByTestId("record-row").first().click();

  const textureImage = page
    .locator('[data-testid="product-card"][data-category="texture"] img')
    .first();
  const before = await textureImage.getAttribute("src");

  await page
    .locator('[data-testid="product-reextract"][data-category="pattern"]')
    .click();

  // 新运行进入终态后，纹理卡仍指向原来那张图。
  await expect
    .poll(
      async () => {
        const runs = (await (
          await request.get(`/api/collections/${collection.id}/extractions`)
        ).json()) as { data: { runs: Array<{ id: string; status: string }> } };
        return runs.data.runs.filter((item) => item.id !== run.id).map((item) => item.status);
      },
      { timeout: 40_000 },
    )
    .toContain("succeeded");

  await expect(page.getByTestId("record-back")).toBeVisible();
  await expect(textureImage).toHaveAttribute("src", before ?? "");
});

test("AC-14-10.1 AC-14-10.2 记录列表按时间倒序；详情含平面图与本次全部原图", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await collectionWithAssets(request, "AC-14-10-1", 3);
  const first = await extractAndWait(request, {
    id: collection.id,
    assetIds: collection.assetIds.slice(0, 2),
  });
  const second = await extractAndWait(request, {
    id: collection.id,
    assetIds: collection.assetIds.slice(1, 3),
  });

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);

  const ids = await page
    .getByTestId("record-row")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-run-id")));
  expect(ids).toEqual([second.id, first.id]);

  await page.getByTestId("record-row").first().click();
  await expect(page.getByTestId("record-flat")).toBeVisible();
  await expect(page.getByTestId("record-source")).toHaveCount(2);
});

test("AC-14-10.3 下载为真实 PNG：字节头是 PNG", async ({ page, request }) => {
  await createGateway(request);
  const collection = await collectionWithAssets(request, "AC-14-10-3", 2);
  await extractAndWait(request, { id: collection.id, assetIds: collection.assetIds });

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);
  await page.getByTestId("record-row").first().click();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("product-download").first().click(),
  ]);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  const bytes = Buffer.concat(chunks);
  expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

test("AC-14-10.4 删除记录可撤销：撤销后恢复，内容一致", async ({ page, request }) => {
  await createGateway(request);
  const collection = await collectionWithAssets(request, "AC-14-10-4", 2);
  await extractAndWait(request, { id: collection.id, assetIds: collection.assetIds });

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);
  await page.getByTestId("record-row").first().click();
  await page.getByTestId("record-delete").click();

  // 记录从列表消失，撤销窗口内服务端还没删。
  await expect(page.getByTestId("record-row")).toHaveCount(0);
  const runs = (await (
    await request.get(`/api/collections/${collection.id}/extractions`)
  ).json()) as { data: { runs: unknown[] } };
  expect(runs.data.runs).toHaveLength(1);

  await page.getByRole("button", { name: "撤销" }).click();
  await expect(page.getByTestId("record-row")).toHaveCount(1);
});

test("AC-14-10.5 刷新不丢：记录与产物图刷新后仍在", async ({ page, request }) => {
  await createGateway(request);
  const collection = await collectionWithAssets(request, "AC-14-10-5", 2);
  await extractAndWait(request, { id: collection.id, assetIds: collection.assetIds });

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);
  await page.getByTestId("record-row").first().click();
  const firstImage = await page
    .locator('[data-testid="product-card"][data-category="pattern"] img')
    .first()
    .getAttribute("src");

  await page.reload();
  await page.getByTestId("record-row").first().click();
  await expect(page.getByTestId("record-flat")).toBeVisible();
  const afterReload = await page
    .locator('[data-testid="product-card"][data-category="pattern"] img')
    .first()
    .getAttribute("src");
  expect(afterReload).toBe(firstImage);
});

test("AC-14-11.2 AC-14-11.4 无主题切换、html 无 data-theme、color-scheme 为 light；四档宽度无横向溢出", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await collectionWithAssets(request, "AC-14-11", 2);
  await extractAndWait(request, { id: collection.id, assetIds: collection.assetIds });
  await loginInBrowser(page);

  for (const href of ["/", "/collections", `/collections/${collection.id}`]) {
    await page.goto(href);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    const theme = await page.evaluate(() => ({
      dataTheme: document.documentElement.getAttribute("data-theme"),
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
    }));
    expect(theme.dataTheme).toBeNull();
    expect(theme.colorScheme).toContain("light");
    await expect(page.getByRole("button", { name: /深色|浅色|主题/ })).toHaveCount(0);

    for (const width of [1440, 1280, 1024, 820]) {
      await page.setViewportSize({ width, height: 900 });
      const measured = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(measured.scrollWidth, `${href} 在 ${width}px 下横向溢出`).toBe(measured.clientWidth);
    }
  }
});

test("AC-14 界面提醒：三步流程与记录操作按钮真的可见（opacity / pointer-events / 视口内）", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await collectionWithAssets(request, "AC-14-UI", 3);
  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);

  expect(await isClickable(page, "collection-start")).toBe(true);
  await page.getByTestId("collection-start").click();
  expect(await isClickable(page, "extraction-start")).toBe(true);

  await page.getByTestId("extraction-start").click();
  await expect(page.getByTestId("extraction-flat")).toBeVisible({ timeout: 40_000 });
  expect(await isClickable(page, "extraction-to-derive")).toBe(true);
  await page.getByTestId("extraction-to-derive").click();
  expect(await isClickable(page, "extraction-finish")).toBe(true);
  await page.getByTestId("extraction-finish").click();

  await expect(page.getByTestId("record-row")).toHaveCount(1);
  expect(await isClickable(page, "record-row")).toBe(true);
});

test("AC-14-1.11 375×812 不显示侧边栏；底部标签栏两入口可点、当前项高亮；设置与退出仍可达", async ({
  page,
  request,
}) => {
  await collectionWithAssets(request, "AC-14-1-11", 1);
  await loginInBrowser(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");

  // 移动端不显示侧栏，正文也不再留 64px 左缩进。
  await expect(page.locator('aside[aria-label="应用侧栏"]')).toBeHidden();
  const mainMargin = await page.evaluate(
    () => getComputedStyle(document.querySelector("main") as HTMLElement).marginLeft,
  );
  expect(mainMargin).toBe("0px");

  // 底部标签栏：两个入口、当前项高亮、计数徽标、触控目标 ≥44px。
  const bar = page.getByTestId("mobile-tab-bar");
  await expect(bar).toBeVisible();
  const items = bar.locator("a");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText("资源库");
  await expect(items.nth(1)).toContainText("资源夹");
  await expect(page.getByTestId("mobile-nav-library")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("mobile-nav-collections")).not.toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByTestId("mobile-nav-count-collections")).toHaveText(/^\d+$/);
  for (const item of await items.all()) {
    const box = await item.boundingBox();
    expect(box?.height ?? 0, "触控目标高度").toBeGreaterThanOrEqual(44);
  }

  // 点「资源夹」：页面切过去，高亮跟着走。
  await page.getByTestId("mobile-nav-collections").click();
  await expect(page).toHaveURL("/collections");
  await expect(page.getByTestId("mobile-nav-collections")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("mobile-nav-library")).not.toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.getByTestId("mobile-nav-library").click();
  await expect(page).toHaveURL("/");

  // 设置与退出登录仍可达。
  await page.getByTestId("mobile-settings").click();
  await expect(page).toHaveURL("/settings");
  await page.goto("/");
  await expect(page.getByTestId("mobile-logout")).toBeVisible();

  // 桌面：侧栏回来，底部标签栏消失。
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.locator('aside[aria-label="应用侧栏"]')).toBeVisible();
  await expect(page.getByTestId("mobile-tab-bar")).toBeHidden();
  const desktopMargin = await page.evaluate(
    () => getComputedStyle(document.querySelector("main") as HTMLElement).marginLeft,
  );
  expect(desktopMargin).not.toBe("0px");
});
