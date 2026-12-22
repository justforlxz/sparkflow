import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import pg from "pg";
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
 * 删除素材的界面验收（MKACG-1006、AC-DEL2-1 ~ AC-DEL2-4）。
 *
 * 删除只删素材（`library_asset`）与磁盘上的素材文件，**不动原图**；撤销窗口 5 秒，
 * 窗口内界面先把它当不存在，窗口结束才真的发 `DELETE /api/library/[assetId]`。
 * 断言落在用户与运维能看见的东西上：产物卡状态、接口条数、原图接口还打得开。
 */

async function libraryTotal(request: APIRequestContext, collectionId: string): Promise<number> {
  return (await listLibrary(request, collectionId)).total;
}

/** 资源夹里这些原图在 `media_asset` 里的行数：删除素材不应该改动它们（AC-DEL2-4）。 */
async function mediaAssetCount(assetIds: string[]): Promise<number> {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const result = await pool.query<{ count: string }>(
      'SELECT count(*) FROM "media_asset" WHERE id = ANY($1::text[])',
      [assetIds],
    );
    return Number(result.rows[0]?.count ?? 0);
  } finally {
    await pool.end();
  }
}

async function expectOriginalStillServed(
  request: APIRequestContext,
  assetIds: string[],
): Promise<void> {
  for (const assetId of assetIds) {
    const response = await request.get(`/api/files/assets/${assetId}`);
    expect(response.status(), `原图 ${assetId} 应该还打得开`).toBe(200);
    expect(response.headers()["content-type"]).toContain("image/");
  }
}

/** 打开这条记录详情。 */
async function openRecord(page: Page, collectionId: string): Promise<void> {
  await page.goto(`/collections/${collectionId}`);
  await page.getByTestId("record-row").first().click();
  await expect(page.getByTestId("record-detail")).toBeVisible();
}

test.beforeEach(async ({ request }) => {
  await prepareAgents(request);
});

test.afterAll(async ({ request }) => {
  await cleanupLibraryData(request);
});

test("AC-DEL2-1 AC-DEL2-4 单条删除：该卡变「未提取」、别的卡不受影响，原图与磁盘文件不变", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-DEL2-1"), 2);
  await extractAndWait(request, { id: collection.id, assetIds: collection.assetIds });
  expect(await libraryTotal(request, collection.id)).toBe(2);
  expect(await mediaAssetCount(collection.assetIds)).toBe(2);

  await loginInBrowser(page);
  await openRecord(page, collection.id);

  await page
    .locator('[data-testid="product-delete"][data-category="pattern"]')
    .click();

  // 撤销窗口内：图案卡变「未提取」，纹理卡仍有产物。
  await expect(
    page.locator('[data-testid="product-card"][data-category="pattern"]'),
  ).toHaveAttribute("data-state", "idle");
  await expect(
    page.locator('[data-testid="product-card"][data-category="texture"]'),
  ).toHaveAttribute("data-state", "done");

  // 窗口结束：服务端真的删了，另一条还在。
  await expect
    .poll(async () => libraryTotal(request, collection.id), { timeout: 15_000 })
    .toBe(1);

  // 原图与资源夹不受影响（AC-DEL2-4）。
  expect(await mediaAssetCount(collection.assetIds)).toBe(2);
  await expectOriginalStillServed(request, collection.assetIds);
});

test("AC-DEL2-3 5 秒内撤销：产物回到界面，服务端一直没有删", async ({ page, request }) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-DEL2-3"), 2);
  await extractAndWait(request, { id: collection.id, assetIds: collection.assetIds });

  await loginInBrowser(page);
  await openRecord(page, collection.id);

  await page
    .locator('[data-testid="product-delete"][data-category="pattern"]')
    .click();
  await expect(
    page.locator('[data-testid="product-card"][data-category="pattern"]'),
  ).toHaveAttribute("data-state", "idle");

  await page.getByRole("button", { name: "撤销" }).click();
  await expect(
    page.locator('[data-testid="product-card"][data-category="pattern"]'),
  ).toHaveAttribute("data-state", "done");

  // 撤销后服务端一条都没少。
  expect(await libraryTotal(request, collection.id)).toBe(2);
});

test("AC-DEL2-2 批量删除：勾选多条 → 确认弹窗 → 两张卡都变「未提取」", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-DEL2-2"), 2);
  await extractAndWait(request, { id: collection.id, assetIds: collection.assetIds });
  expect(await libraryTotal(request, collection.id)).toBe(2);

  await loginInBrowser(page);
  await openRecord(page, collection.id);

  const checkboxes = page.getByTestId("product-select");
  await expect(checkboxes).toHaveCount(2);
  for (let index = 0; index < 2; index += 1) await checkboxes.nth(index).check();
  await expect(page.getByTestId("asset-selection-count")).toContainText("2");

  await page.getByTestId("asset-delete-selected").click();
  const dialog = page.getByRole("dialog", { name: "删除素材" });
  await expect(dialog).toContainText("将删除 2 条素材");
  await dialog.getByTestId("library-delete-confirm").click();
  await expect(dialog).toBeHidden();

  // 撤销窗口内：两张卡都当「未提取」。
  await expect(page.locator('[data-testid="product-card"][data-state="done"]')).toHaveCount(0);

  // 窗口结束：服务端两条都没了。
  await expect
    .poll(async () => libraryTotal(request, collection.id), { timeout: 15_000 })
    .toBe(0);
});
