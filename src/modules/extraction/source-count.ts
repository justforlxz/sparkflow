/**
 * 一次提取接受的原图张数（ADR 0014 第 3 节、AC-14-2.1、AC-14-2.5）。
 *
 * 2 到 5 张是**产品约束**：1 张没有融合意义，超过 5 张收益递减且远超模型上下文。
 * 下限与上限只写在 `constants.ts` 一处，接口与单测都从这里取。
 */
import { AppError } from "@/lib/errors";
import { EXTRACTION_VALIDATION_CODES, MAX_SOURCE_ASSETS, MIN_SOURCE_ASSETS } from "./constants";

/**
 * 张数合法就返回，越界就抛 `VALIDATION_FAILED`，业务子码 `SOURCE_COUNT_OUT_OF_RANGE`
 * （接口层翻成 400，`details.code` 原样给调用方）。这是**唯一**一处判定张数的地方：
 * 请求体校验（`schema.ts`）只看形状，不重复写一遍上下限。
 */
export function assertSourceCount(count: number): void {
  if (Number.isInteger(count) && count >= MIN_SOURCE_ASSETS && count <= MAX_SOURCE_ASSETS) return;

  throw AppError.validationFailed(
    `一次提取需要 ${MIN_SOURCE_ASSETS} 到 ${MAX_SOURCE_ASSETS} 张原图，本次选了 ${count} 张`,
    {
      code: EXTRACTION_VALIDATION_CODES.sourceCountOutOfRange,
      count,
      min: MIN_SOURCE_ASSETS,
      max: MAX_SOURCE_ASSETS,
    },
  );
}
