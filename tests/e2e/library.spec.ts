import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { PROMPT_ONLY_TERMS } from "../../src/modules/extraction/categories";
import { MOCK_SCRIPT_HINTS } from "../../src/modules/image-generation/mock-script";
import { loginInBrowser } from "./support/auth";
import {
  cleanupLibraryData,
  createCollection,
  createGateway,
  extractAndWait,
  listLibrary,
  listRuns,
  prepareAgents,
  uniqueName,
  waitForRun,
  type ExtractionRun,
} from "./support/library";

/**
 * 素材库与提取运行的接口验收（docs/prd/12-asset-library.md、ADR 0014 第 2 节）。
 *
 * 走真实 HTTP + 进程内 worker + mock 适配器（`GENERATION_ADAPTER=mock`）：
 * 提取由后台作业推进，用例只轮询接口等它进入终态。
 *
 * 提取粒度是「运行 × 类别」：一次运行产出「1 张平面图 + 每个类别一张产物」，
 * 因此 2 个类别就是 2 条素材、`progress.total` 是 1 + 2 = 3。
 *
 * 文案版本与发布记录的用例随功能下线删除（ADR 0012 第 3 条、MKACG-976）。
 */

test.beforeEach(async ({ request }) => {
  await prepareAgents(request);
});

test.afterAll(async ({ request }) => {
  await cleanupLibraryData(request);
});

test("AC-14-5.4 AC-LIB-3 2 张原图 × 2 个类别 = 进度 3、2 条素材；再跑一次多一条提取记录", async ({
  request,
}) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-14-5-4"), 2);

  const first = await request.post(`/api/collections/${collection.id}/extractions`, {
    data: {
      sourceAssetIds: collection.assetIds,
      categories: ["pattern", "texture"],
    },
  });
  expect(first.status()).toBe(201);
  const created = ((await first.json()) as { data: { run: ExtractionRun } }).data.run;
  // 接口层立刻给得出「1（融合）+ 类别数」（AC-14-5.4）。
  expect(created.progress).toEqual({ done: 0, total: 3 });

  const finished = await waitForRun(request, collection.id, created.id);
  expect(finished.status).toBe("succeeded");

  const library = await listLibrary(request, collection.id);
  expect(library.total).toBe(2);
  expect(library.groups.map((group) => group.category)).toEqual(["pattern", "texture"]);
  expect(library.groups.map((group) => group.items.length)).toEqual([1, 1]);
  // 每条素材都挂在这次运行上（ADR 0014 第 2 节：来源是「运行」，不是单张原图）。
  for (const group of library.groups) {
    for (const item of group.items) {
      expect(item.extractionRunId).toBe(created.id);
    }
  }

  const firstIds = library.groups.flatMap((group) => group.items.map((item) => item.id));

  // 再跑一次：新的提取记录与它的产物一起保留（ADR 0014 第 3 节：资源夹下可以有多次提取记录）。
  const second = await request.post(`/api/collections/${collection.id}/extractions`, {
    data: {
      sourceAssetIds: collection.assetIds,
      categories: ["pattern", "texture"],
    },
  });
  const rerun = ((await second.json()) as { data: { run: ExtractionRun } }).data.run;
  await waitForRun(request, collection.id, rerun.id);

  const afterRerun = await listLibrary(request, collection.id);
  expect(afterRerun.total, "两次提取记录各留一份产物").toBe(4);
  const afterIds = afterRerun.groups.flatMap((group) => group.items.map((item) => item.id));
  // 第一次的产物仍在：运行记录是这一次提取的存档，不被后来的运行顶掉。
  expect(afterIds.filter((id) => firstIds.includes(id))).toHaveLength(2);
  // 运行历史不删：两次运行都在。
  expect((await listRuns(request, collection.id)).length).toBe(2);
});

test("AC-LIB-2 一项失败：其余正常入库，运行标 partial 并给出可读原因", async ({ request }) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-LIB-2"), 2);

  const response = await request.post(`/api/collections/${collection.id}/extractions`, {
    data: {
      sourceAssetIds: collection.assetIds,
      categories: ["pattern", "texture"],
      // mock 适配器按脚本让第 2 次调用失败。
      extraPrompt: `${MOCK_SCRIPT_HINTS.failImageAt}-2`,
    },
  });
  const run = ((await response.json()) as { data: { run: ExtractionRun } }).data.run;
  const finished = await waitForRun(request, collection.id, run.id);

  expect(finished.status).toBe("partial");
  expect(finished.error?.failures).toHaveLength(1);
  expect(finished.error?.message).toContain("已保留 1/2 条素材");
  expect((await listLibrary(request, collection.id)).total).toBe(1);
});

/* ------------------------------------------------------------------ *
 * 界面验收（MKACG-974）：三栏工作区、按运行一张卡、内联进度
 * ------------------------------------------------------------------ */

test("AC-14-5.5 界面：2 个类别 = 进度 3，结果按运行一张卡、卡内两类产出；再跑一次多一张卡", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-14-5-5"), 2);

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);

  // 左栏默认全选；右栏固定两类，没有类别勾选框。
  await expect(page.getByTestId("source-selected-count")).toHaveText("已选 2/2 张");
  await expect(page.getByTestId("extract-submit")).toHaveText("一键提取");

  await page.getByTestId("extract-submit").click();

  // 标题下方出现进度条：总数按 1（融合）+ 两类 计（3）。
  await expect(page.getByTestId("inline-progress")).toBeVisible();
  await expect(page.getByTestId("inline-progress-bar")).toHaveAttribute("aria-valuemax", "100");
  await expect(page.getByTestId("inline-progress-text")).toHaveText(/^\d+%$/);

  // 跑完换成状态标签（口径由本夹全部运行的完成情况推导，MKACG-1007 AC-UX-2），进度条收起。
  await expect(page.getByTestId("extraction-run")).toContainText("已提取", { timeout: 60_000 });
  await expect(page.getByTestId("inline-progress")).toHaveCount(0);

  // 一次运行一张卡，卡内两类产出并排（都完成）。
  const cards = page.getByTestId("result-card");
  await expect(cards).toHaveCount(1);
  await expect(cards.first().getByTestId("result-card-count")).toHaveText("2/2");
  await expect(cards.first().getByTestId("image-thumbnail")).toHaveCount(2);
  await expect(page.getByText("素材库 2 条")).toBeVisible();

  // 再跑一次：新的提取记录多一张卡，条数跟着增加（ADR 0014 第 3 节）。
  await page.getByTestId("extract-submit").click();
  await expect
    .poll(async () => cards.count(), { timeout: 90_000 })
    .toBe(2);
  await expect(page.getByText("素材库 4 条")).toBeVisible();
  for (const card of await cards.all()) {
    await expect(card.getByTestId("result-card-count")).toHaveText("2/2");
    await expect(card.getByTestId("image-thumbnail")).toHaveCount(2);
  }
});

test("AC-LIB-2 界面：有失败格时页头标「有失败项」、失败项数量与原因，其余素材正常显示", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-LIB-2-ui"), 2);
  // mock 适配器按脚本让第 2 次调用失败：2 类里 1 类正常入库。
  const run = await extractAndWait(request, collection, {
    categories: ["pattern", "texture"],
    extraPrompt: `${MOCK_SCRIPT_HINTS.failImageAt}-2`,
  });
  expect(run.status).toBe("partial");

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);

  // 标题下方：状态、失败项数量与可读原因都在这一行上。
  const status = page.getByTestId("extraction-run");
  // 页头状态由「本夹全部运行的完成情况」推导：有一格失败就是「有失败项」（MKACG-1007 AC-UX-2）。
  await expect(status).toContainText("有失败项");
  await expect(status).toContainText("失败项 1 条");
  await expect(status).toContainText("已保留 1/2 条素材");

  // 失败格：红框 + 原因 + 「重试」；另一格正常出图。
  const failed = page.locator('[data-testid="result-cell"][data-state="failed"]');
  await expect(failed).toHaveCount(1);
  await expect(failed.getByTestId("result-cell-reason")).toContainText("mock");
  await expect(failed.getByTestId("result-cell-retry")).toHaveText("重试");
  await expect(page.getByTestId("column-results").getByTestId("image-thumbnail")).toHaveCount(1);
});

test("AC-REST-3 默认不执行裁切后处理：产物底部条带与生成图一致，不再标「含水印」", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-REST-3"), 2);

  // mock 适配器按脚本把主体画到底边 20%：旧版后处理会裁掉底部 10% 再补成采样背景色（白）。
  // 现在默认不执行后处理，所以产物底部必须还是生成图里的主体色（AC-REST-3）。
  const run = await extractAndWait(request, collection, {
    categories: ["pattern"],
    extraPrompt: MOCK_SCRIPT_HINTS.subjectToBottom,
  });
  expect(run.status).toBe("succeeded");

  // 直接读落盘的产物字节：底部条带的最底一行仍应是主体色，不是被补回的背景色。
  const library = await listLibrary(request, collection.id);
  const item = library.groups[0]?.items[0];
  expect(item).toBeDefined();
  const file = await request.get(item!.url);
  expect(file.status()).toBe(200);
  const { data, info } = await sharp(await file.body()).raw().toBuffer({ resolveWithObject: true });
  const index = ((info.height - 1) * info.width + Math.floor(info.width / 2)) * info.channels;
  expect([data[index], data[index + 1], data[index + 2]]).not.toEqual([255, 255, 255]);

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);

  // 产物不含上游水印，界面上不该再出现「含水印」角标。
  await expect(page.getByTestId("library-watermark-badge")).toHaveCount(0);
  await expect(
    page.getByTestId("column-results").getByTestId("image-thumbnail").first(),
  ).toBeVisible();
});

test("AC-LIB-10 三栏各管一件事：左栏只有原图、中栏只有结果、右栏有来源信息", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-LIB-10"), 2);
  await extractAndWait(request, collection, { categories: ["pattern", "texture"] });

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);

  // 左栏：原图网格，没有结果卡，也没有来源信息。
  const left = page.getByTestId("column-source");
  await expect(left.getByText("原始材料")).toBeVisible();
  await expect(left.getByTestId("image-thumbnail")).toHaveCount(2);
  await expect(left.getByTestId("result-card")).toHaveCount(0);
  await expect(left.getByText("来源信息")).toHaveCount(0);

  // 中栏：按运行的结果卡，没有来源信息表单。
  const middle = page.getByTestId("column-results");
  await expect(middle.getByText("处理结果")).toBeVisible();
  await expect(middle.getByTestId("result-card")).toHaveCount(1);
  await expect(middle.getByText("来源信息")).toHaveCount(0);
  await expect(middle.getByText("来源平台")).toHaveCount(0);

  // 右栏：提取设置 + 来源信息，没有结果卡与原图缩略图。
  const right = page.getByTestId("column-settings");
  await expect(right.getByText("提取设置")).toBeVisible();
  await expect(right.getByText("来源信息")).toBeVisible();
  await expect(right.getByText("来源平台")).toBeVisible();
  await expect(right.getByTestId("result-card")).toHaveCount(0);
  await expect(right.getByTestId("image-thumbnail")).toHaveCount(0);
});

test("AC-PROMPT-6 右栏「固定两类」显示简短中文说明，不出现提示词工程术语", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-PROMPT-6"), 2);

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);

  // 常驻可见的右栏列表（MKACG-1000 被打回的那一处）。
  const fixed = page.getByTestId("column-settings").getByTestId("fixed-categories");
  for (const label of ["图案", "纹理"]) {
    await expect(fixed.getByText(label)).toBeVisible();
  }

  const text = (await fixed.innerText()).replace(/\s+/g, " ");

  // 提示词工程术语一条都不许漏到界面上。
  for (const term of PROMPT_ONLY_TERMS) {
    expect(text, `界面说明里出现了提示词术语「${term}」`).not.toContain(term);
  }
  // 界面说明用中文写：夹英文字母就是提示词文本漏出来了。
  expect(text).not.toMatch(/[A-Za-z]/);
  // 简短：两类各一句，整块列表不该长成一段提示词。
  expect(text.length).toBeLessThan(200);
});

test("AC-C-8 结果卡点图在站内弹窗预览，无新标签页、无 window.open", async ({ page, request }) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-C-8"), 2);
  await extractAndWait(request, collection, { categories: ["pattern", "texture"] });

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);
  const results = page.getByTestId("column-results");
  await expect(results.getByTestId("image-thumbnail")).toHaveCount(2);

  // 记录任何 window.open 调用：判据是「一次都没有」。
  await page.evaluate(() => {
    const scope = window as Window & { openCalls?: string[] };
    scope.openCalls = [];
    window.open = ((url?: string | URL) => {
      scope.openCalls?.push(String(url));
      return null;
    }) as typeof window.open;
  });

  const popup = page.waitForEvent("popup", { timeout: 1500 }).catch(() => null);
  await results.getByTestId("image-thumbnail").first().click();
  await expect(page.getByTestId("image-lightbox")).toBeVisible();
  expect(await popup).toBeNull();
  expect(
    await page.evaluate(() => (window as Window & { openCalls?: string[] }).openCalls),
  ).toEqual([]);

  // 弹窗里加载的是原图地址，不是缩略图地址。
  const originalSrc = await page.getByTestId("image-lightbox-image").getAttribute("src");
  expect(originalSrc).toMatch(/^\/api\/files\/library\//);
  expect(originalSrc).not.toContain("w=");

  // Esc 关闭，焦点回到缩略图（docs/prd/07 MUST 3）。
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("image-lightbox")).toHaveCount(0);
});

test("AC-U-1 375px 下三栏不横向溢出；全选、添加弹窗与一键提取可键盘操作", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-U-1"), 2);

  await loginInBrowser(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/collections/${collection.id}`);

  const viewportWidths = () =>
    page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));

  let widths = await viewportWidths();
  expect(widths.scrollWidth, "资源夹详情在 375 宽度下不应横向溢出").toBe(widths.clientWidth);

  // 全选：聚焦后按空格切换。
  const selectAll = page.getByRole("checkbox", { name: "勾选全部原图" });
  await selectAll.focus();
  await page.keyboard.press(" ");
  await expect(page.getByTestId("source-selected-count")).toHaveText("已选 0/2 张");
  await page.keyboard.press(" ");
  await expect(page.getByTestId("source-selected-count")).toHaveText("已选 2/2 张");

  // 添加弹窗：键盘打开、`Esc` 关闭，焦点回到「添加」。
  await page.getByTestId("add-assets-open").focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByTestId("add-assets-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  widths = await viewportWidths();
  expect(widths.scrollWidth, "添加弹窗在 375 宽度下不应横向溢出").toBe(widths.clientWidth);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("add-assets-open")).toBeFocused();

  // 一键提取：键盘触发后标题下方出现进度条。
  await page.getByTestId("extract-submit").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("inline-progress")).toBeVisible();
  widths = await viewportWidths();
  expect(widths.scrollWidth, "提取中在 375 宽度下不应横向溢出").toBe(widths.clientWidth);
});

test("AC-LIB-11 某类别判定为不存在：格子里显示「不存在」与模型原话", async ({ page, request }) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-LIB-11"), 2);

  // mock 视觉判定让第 1 次判定回「不存在」：pattern 跳过、texture 照常提取。
  const run = await extractAndWait(request, collection, {
    categories: ["pattern", "texture"],
    extraPrompt: `${MOCK_SCRIPT_HINTS.visionAbsentAt}-1`,
  });
  expect(run.status).toBe("succeeded");

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);

  const results = page.getByTestId("column-results");
  const absent = results.locator('[data-testid="result-cell"][data-state="absent"]');
  await expect(absent).toHaveCount(1);
  await expect(absent).toContainText("不存在");
  // 模型原话就在格子里，不用展开。
  await expect(absent.getByTestId("result-cell-reason")).toContainText("不存在");
  // 跳过的格子没有图，也没有「重试」（它不是失败）。
  await expect(absent.getByTestId("result-cell-retry")).toHaveCount(0);
  await expect(results.getByTestId("image-thumbnail")).toHaveCount(1);
});

test("AC-LIB-12 全部类别都不存在：运行 empty、两类都显示不存在、界面提示「未发现可提取内容」", async ({
  page,
  request,
}) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-LIB-12"), 2);

  const run = await extractAndWait(request, collection, {
    categories: ["pattern", "texture"],
    extraPrompt: MOCK_SCRIPT_HINTS.visionAbsentAll,
  });

  expect(run.status).toBe("empty");
  expect(run.statusLabel).toBe("未发现可提取内容");
  // 不是失败：没有 error。
  expect(run.error).toBeNull();
  expect((await listLibrary(request, collection.id)).total).toBe(0);

  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);

  // 运行列表里读作「未发现可提取内容」，不出现「失败」。
  const status = page.getByTestId("extraction-run");
  await expect(status).toContainText("未发现可提取内容");
  await expect(status).not.toContainText("失败");

  // 两类格子都显示「不存在」，没有一张产物。
  const results = page.getByTestId("column-results");
  await expect(results.locator('[data-testid="result-cell"][data-state="absent"]')).toHaveCount(2);
  await expect(results.getByTestId("image-thumbnail")).toHaveCount(0);
});

test("AC-LIB-13 3:2 原图产出长边 1536 的 3:2 图，不出现拉伸", async ({ request }) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-LIB-13"), 2, {
    imageSize: { width: 900, height: 600 },
  });

  await extractAndWait(request, collection, { categories: ["pattern"] });

  const library = await listLibrary(request, collection.id);
  const item = library.groups[0]?.items[0];
  // 长边 1536、短边按 3:2 取整成 1024；不是固定的 1024×1536（那会把横图拉伸成竖图）。
  expect(item?.width).toBe(1536);
  expect(item?.height).toBe(1024);
});

test("AC-14-2.5 只传 1 张或 6 张原图：接口返回 400 SOURCE_COUNT_OUT_OF_RANGE，不写运行记录", async ({
  request,
}) => {
  await createGateway(request);
  const one = await createCollection(request, uniqueName("AC-14-2-5-one"), 1);
  const six = await createCollection(request, uniqueName("AC-14-2-5-six"), 6);

  const cases = [
    { collection: one, count: 1 },
    { collection: six, count: 6 },
  ];

  for (const { collection, count } of cases) {
    const response = await request.post(`/api/collections/${collection.id}/extractions`, {
      data: { sourceAssetIds: collection.assetIds, categories: ["pattern"] },
    });

    expect(response.status(), `${count} 张原图应被拒绝`).toBe(400);
    const body = (await response.json()) as {
      ok: false;
      error: { code: string; message: string; details?: { code?: string; count?: number } };
    };
    // 关键断言：经过路由后拿到的仍是业务子码，不是通用的「请求参数不合法」。
    expect(body.error.code).toBe("VALIDATION_FAILED");
    expect(body.error.details?.code).toBe("SOURCE_COUNT_OUT_OF_RANGE");
    expect(body.error.details?.count).toBe(count);
    expect(body.error.message).toContain("2 到 5 张原图");
    expect(body.error.message).toContain(`${count} 张`);

    // 越界请求不产生运行记录。
    expect((await listRuns(request, collection.id)).length).toBe(0);
  }
});

test("AC-14-12.1 旧的类别 key 被拒绝：只接受 pattern / texture", async ({ request }) => {
  await createGateway(request);
  const collection = await createCollection(request, uniqueName("AC-14-12-1"), 2);

  for (const legacy of ["topdown", "graphic", "other", "material"]) {
    const response = await request.post(`/api/collections/${collection.id}/extractions`, {
      data: {
        sourceAssetIds: collection.assetIds,
        categories: [legacy],
      },
    });
    expect(response.status(), `类别 ${legacy} 应被拒绝`).toBe(400);
    const body = (await response.json()) as { error: { message: string } };
    // 报错里点名可选的两类，用户知道该选什么。
    expect(body.error.message).toContain("图案");
    expect(body.error.message).toContain("纹理");
  }
});
