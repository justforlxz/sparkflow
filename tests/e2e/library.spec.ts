import { expect, test } from "@playwright/test";
import sharp from "sharp";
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
 * 界面验收（三步流程、记录回看、分页搜索）在 `extraction-ui.spec.ts`。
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

test("AC-REST-3 AC-WM-3 默认不执行裁切后处理：产物底部条带与生成图一致，界面不标「含水印」", async ({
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

  // 新通道出图本身不带水印：产物卡上不该出现「含水印」角标（AC-WM-3）。
  await loginInBrowser(page);
  await page.goto(`/collections/${collection.id}`);
  await page.getByTestId("record-row").first().click();
  await expect(page.getByTestId("product-card").first()).toBeVisible();
  await expect(page.getByTestId("library-watermark-badge")).toHaveCount(0);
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
