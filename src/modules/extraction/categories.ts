/**
 * 提取类别的登记表（ADR 0014 第 2 节「第二段：派生」、docs/prd/12 MUST 2、AC-14-5.1）。
 *
 * 只留两类：`pattern`（图案）与 `texture`（纹理）。旧的「桌面俯视图」类别就是融合产物本身
 * （平面图），不再是派生类别；「形象设计」与「其他（历史）」没有产品含义，一并删除
 * （ADR 0014 第 4 节）。
 * 加第三类只改这里一处（AGENTS.md 硬性规则 1）。
 *
 * 每个类别带**三句话**，分别给两个模型与用户看：
 *
 * - `description`：给**用户**看，渲染在资源夹详情右栏「提取设置」→「固定两类」列表里，
 *   必须是一句简短中文，**不得**出现提示词工程术语（AC-PROMPT-6）；
 * - `promptDescription`：拼进**生图**提示词，写可判定的几何约束（AC-PROMPT-1、AC-PROMPT-2）；
 * - `presenceQuestion`：给**视觉判定**模型，只问「这张平面图里有没有该主体」。
 *
 * 三项都**必须分开写**：
 *
 * 1. 界面说明与提示词描述共用一段文本时，提示词工程术语会直接漏到界面上（2026-11-25 合并前被打回）；
 * 2. 判定问法拿产物形态当问题问，两类会全判「不存在」——连有图案的桌垫也一样（MUST 2b-1、
 *    AC-LIB-16）：`promptDescription` 写的是产物形态，模型会判断「这张照片是不是已经处理好的成品」，
 *    斜拍原图当然答「没有」。
 *
 * **MUST NOT** 让它们共用一句话。
 */
export interface ExtractionCategoryDefinition {
  readonly value: string;
  readonly label: string;
  /** 给**界面**看的简短中文说明，逐字取自 docs/prd/05 的类别表；不得出现提示词工程术语。 */
  readonly description: string;
  /** 拼进**生图**提示词的提取目标描述，写成给图片模型看的正向描述（可判定的几何约束）。 */
  readonly promptDescription: string;
  /**
   * 拼进**视觉判定**提示词的问题，只问平面图里有没有该主体。
   * 不得出现产物形态的措辞（摆正、均匀、可平铺、背景干净）—— 那会让斜拍原图一律判「不存在」。
   */
  readonly presenceQuestion: string;
}

/**
 * 只允许出现在提示词里的术语（AC-PROMPT-6）：界面文案一条都不许出现。
 *
 * 单测（`categories.test.ts`）与端到端用例（`tests/e2e/library.spec.ts`）都从这一份取，
 * 增加术语只改这里一处。
 */
export const PROMPT_ONLY_TERMS = [
  "orthographic",
  "zero perspective",
  "zero foreshortening",
  "exactly horizontal or vertical",
  "This is a material texture, not a scene",
] as const;

/** 界面说明的长度上限：「固定两类」列表在 375px 右栏里显示，太长会挤成一段。 */
export const MAX_CATEGORY_DESCRIPTION_LENGTH = 60;

export const EXTRACTION_CATEGORIES = [
  {
    value: "pattern",
    label: "图案",
    description: "从平面图里取出印刷图案，正面平视、轮廓完整、背景干净",
    promptDescription:
      "只取平面图上的印刷图案（卡通人物、插画、物品），单一主体、正面平视（front-on orthographic view，zero perspective，zero foreshortening）；图案里的横线与竖线必须 exactly horizontal or vertical，不倾斜；完整保留图案的原始轮廓；均匀漫射光，no shadows、无高光、无倒影；纯色背景，去掉桌垫边缘与场景；保持图案自身的长宽比，不补画、不拉伸、不裁切",
    presenceQuestion: "这张平面图上是否印有图案（卡通人物、插画、物品之类）？",
  },
  {
    value: "texture",
    label: "纹理",
    description: "只取平面图上重复出现的那一块纹理单元，纹理均匀、四边可拼接，不出现边缘与场景",
    promptDescription:
      "只取重复出现的那一块纹理单元，四边可无缝拼接（matching opposite edges）；这是材质不是场景（This is a material texture, not a scene）；perfectly flat orthographic view，zero perspective，zero foreshortening；所有线与纹理走向必须 exactly horizontal or vertical；均匀漫射光，no shadows、无高光；不要出现桌垫边缘与场景；保持纹理自身的长宽比，不拉伸、不裁切",
    presenceQuestion: "这张平面图上是否能看到重复的材质纹理？",
  },
] as const satisfies readonly ExtractionCategoryDefinition[];

export function findCategory(value: string): ExtractionCategoryDefinition | undefined {
  return EXTRACTION_CATEGORIES.find((entry) => entry.value === value);
}

/** 认不出的 key 原样使用：历史数据里的陌生值不该让整个视图崩掉。 */
export function categoryLabel(value: string): string {
  return findCategory(value)?.label ?? value;
}
