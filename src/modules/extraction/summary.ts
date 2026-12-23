/**
 * 提取运行在界面上的派生读法：哪些运行还要轮询。
 *
 * 纯函数，单测在 `summary.test.ts`。界面只消费结果，不自己判断状态
 * （AGENTS.md 硬性规则 1）。
 */
import { EXTRACTION_ACTIVE_STATUSES } from "./constants";
import type { ExtractionRunView } from "./view";

/** 还没进终态：界面据此决定是否轮询（docs/prd/07 MUST 4）。 */
export function isActiveRun(run: Pick<ExtractionRunView, "status">): boolean {
  return (EXTRACTION_ACTIVE_STATUSES as readonly string[]).includes(run.status);
}
