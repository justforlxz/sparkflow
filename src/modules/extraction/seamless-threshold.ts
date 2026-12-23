/**
 * 四方连续判定的阈值（ADR 0014 第 2 节）。
 *
 * 单独成文件是因为它要同时被两处引用：
 * - 判定（`seamless.ts`，服务端，顶层 `import sharp`）；
 * - 界面（产物卡显示「接缝落差 X / 阈值 Y」，客户端组件）。
 *
 * 组件不能直接 import `seamless.ts`（会把 sharp 带进客户端包），所以阈值放在这个
 * 没有任何依赖的模块里，两边共用同一处定义（AGENTS.md 硬性规则 1）。
 */

/** 接缝落差比值超过它即判定不可平铺。 */
export const SEAM_THRESHOLD = 4;
