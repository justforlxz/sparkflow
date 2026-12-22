/** 请求体校验：发起提取（docs/prd/12「接口」表第一行、ADR 0014 第 2 节）。 */
import { z } from "zod";
import { MAX_EXTRA_PROMPT_LENGTH } from "@/lib/limits";

/**
 * 本文件**只校验形状**，不校验取值与条数：
 *
 * - 类别的可选值与数量来自 `categories.ts`，在 `service.createExtraction` 里判定；
 * - 原图的张数（2 到 5）来自 `source-count.ts` 的 `assertSourceCount`，同样在 service 里判定。
 *
 * 为什么条数不写进 zod（2026-12-22 评审阻断项）：路由先执行 zod，`lib/http.ts` 把 zod
 * 失败统一翻成 `VALIDATION_FAILED` /「请求参数不合法」/ `details.issues`，业务子码
 * `SOURCE_COUNT_OUT_OF_RANGE` 与那句「一次提取需要 2 到 5 张原图，本次选了 N 张」
 * 就永远到不了调用方（AC-14-2.5）。同一条规则只留一处判定。
 */
export const createExtractionSchema = z.object({
  sourceAssetIds: z.array(z.string().trim().min(1)),
  categories: z.array(z.string().trim().min(1)),
  extraPrompt: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    z.string().trim().max(MAX_EXTRA_PROMPT_LENGTH).nullish(),
  ),
});

export type CreateExtractionInput = z.infer<typeof createExtractionSchema>;
