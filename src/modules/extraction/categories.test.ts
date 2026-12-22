import { describe, expect, it } from "vitest";
import {
  EXTRACTION_CATEGORIES,
  MAX_CATEGORY_DESCRIPTION_LENGTH,
  PROMPT_ONLY_TERMS,
  categoryLabel,
  findCategory,
} from "./categories";

/** 类别登记表（ADR 0014 第 2 节、docs/prd/05「内置类别」、AC-14-5.1）。 */
describe("提取类别登记表", () => {
  it("类别集合恰为 pattern / texture，不存在 topdown / graphic / other（AC-14-5.1）", () => {
    expect(EXTRACTION_CATEGORIES.map((entry) => entry.value)).toEqual(["pattern", "texture"]);
    expect(findCategory("pattern")).toBeDefined();
    expect(findCategory("texture")).toBeDefined();
    expect(findCategory("topdown")).toBeUndefined();
    expect(findCategory("graphic")).toBeUndefined();
    expect(findCategory("other")).toBeUndefined();
  });

  it("旧的 material / border 已删除，传进来一律认不出", () => {
    expect(findCategory("material")).toBeUndefined();
    expect(findCategory("border")).toBeUndefined();
  });

  it("每个类别都有中文名、界面说明与给模型看的目标描述", () => {
    for (const entry of EXTRACTION_CATEGORIES) {
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.description.length).toBeGreaterThan(0);
      expect(entry.promptDescription.length).toBeGreaterThan(0);
      expect(entry.presenceQuestion.length).toBeGreaterThan(0);
    }
  });

  it("判定问法与两份描述是不同的话，不共用（MUST 2b-1、AC-LIB-16）", () => {
    for (const entry of EXTRACTION_CATEGORIES) {
      for (const description of [entry.description, entry.promptDescription]) {
        expect(entry.presenceQuestion).not.toBe(description);
        expect(entry.presenceQuestion).not.toContain(description);
      }
      // 界面说明与提示词描述必须是两份文本，不能图省事复用一份（AC-PROMPT-6）。
      expect(entry.description).not.toBe(entry.promptDescription);
    }
    // 两类的问法必须各不相同，否则判定会串味。
    const questions = EXTRACTION_CATEGORIES.map((entry) => entry.presenceQuestion);
    expect(new Set(questions).size).toBe(questions.length);
  });

  it("判定问法只问平面图里有没有主体，不出现产物形态措辞", () => {
    const productFormWording = ["边缘可平铺", "背景干净", "不要透视畸变", "正面俯视", "摆正", "均匀"];
    for (const entry of EXTRACTION_CATEGORIES) {
      for (const wording of productFormWording) {
        expect(entry.presenceQuestion, `${entry.value} 的问法不应包含「${wording}」`).not.toContain(
          wording,
        );
      }
    }
  });

  it("两类提取目标描述各不相同，且都不含「铺满画面」（AC-PROMPT-2）", () => {
    const descriptions = EXTRACTION_CATEGORIES.map((entry) => entry.promptDescription);
    expect(new Set(descriptions).size).toBe(descriptions.length);
    for (const description of descriptions) {
      expect(description).not.toContain("铺满画面");
    }
  });

  it("图案的提取目标描述要求正面平视、保持长宽比、不拉伸（AC-PROMPT-2）", () => {
    const pattern = findCategory("pattern")?.promptDescription ?? "";
    expect(pattern).toContain("正面平视");
    expect(pattern).toContain("zero perspective");
    expect(pattern).toContain("长宽比");
    expect(pattern).toContain("不拉伸");
  });

  it("AC-PROMPT-6 界面说明是简短中文，不含任何提示词工程术语", () => {
    for (const entry of EXTRACTION_CATEGORIES) {
      const description = entry.description;
      for (const term of PROMPT_ONLY_TERMS) {
        expect(description, `${entry.value} 的界面说明出现了提示词术语「${term}」`).not.toContain(term);
      }
      // 界面说明用中文写：夹英文是提示词工程文本漏到界面的信号。
      expect(description, `${entry.value} 的界面说明不应含英文字母`).not.toMatch(/[A-Za-z]/);
      expect(description.length).toBeLessThanOrEqual(MAX_CATEGORY_DESCRIPTION_LENGTH);
    }
  });

  it("认不出的 key 原样返回，不让历史数据把视图打崩", () => {
    expect(categoryLabel("pattern")).toBe("图案");
    expect(categoryLabel("texture")).toBe("纹理");
    expect(categoryLabel("topdown")).toBe("topdown");
    expect(findCategory("legacy-key")).toBeUndefined();
  });
});
