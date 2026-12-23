import { describe, expect, it } from "vitest";
import { isActiveRun } from "./summary";

/**
 * 轮询判定（docs/prd/07 MUST 4）：只有排队与执行中要轮询，
 * 四个终态（含 partial / empty）都不再轮询。
 */
describe("isActiveRun", () => {
  it("排队与执行中要轮询", () => {
    expect(isActiveRun({ status: "queued" })).toBe(true);
    expect(isActiveRun({ status: "running" })).toBe(true);
  });

  it("四个终态都不轮询", () => {
    for (const status of ["succeeded", "partial", "failed", "empty"] as const) {
      expect(isActiveRun({ status }), status).toBe(false);
    }
  });
});
