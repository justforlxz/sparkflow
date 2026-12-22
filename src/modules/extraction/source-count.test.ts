import { describe, expect, it } from "vitest";
import { isAppError } from "@/lib/errors";
import { EXTRACTION_VALIDATION_CODES } from "./constants";
import { assertSourceCount } from "./source-count";

/** 一次提取只接受 2 到 5 张原图（ADR 0014 第 3 节、AC-14-2.1）。 */
describe("一次提取的原图张数", () => {
  it("1 张与 6 张抛错，2、3、5 通过（AC-14-2.1）", () => {
    for (const count of [1, 6, 0, 50]) {
      expect(() => assertSourceCount(count), `${count} 张应当被拒绝`).toThrow();
    }
    for (const count of [2, 3, 5]) {
      expect(() => assertSourceCount(count), `${count} 张应当通过`).not.toThrow();
    }
  });

  it("越界抛 VALIDATION_FAILED，业务子码 SOURCE_COUNT_OUT_OF_RANGE（AC-14-2.5）", () => {
    try {
      assertSourceCount(1);
      throw new Error("应当抛错");
    } catch (error) {
      expect(isAppError(error)).toBe(true);
      if (!isAppError(error)) return;
      expect(error.code).toBe("VALIDATION_FAILED");
      expect(error.status).toBe(400);
      expect(error.details?.code).toBe(EXTRACTION_VALIDATION_CODES.sourceCountOutOfRange);
      expect(error.details).toMatchObject({ count: 1, min: 2, max: 5 });
    }
  });

  it("非整数（NaN、小数）按越界处理，不放过", () => {
    expect(() => assertSourceCount(Number.NaN)).toThrow();
    expect(() => assertSourceCount(2.5)).toThrow();
  });
});
