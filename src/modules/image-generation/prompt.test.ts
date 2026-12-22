import { describe, expect, it } from "vitest";
import { AGENT_DEFAULTS } from "@/modules/agent-config/defaults";
import type { AgentSnapshot } from "@/modules/agent-config/snapshot";
import { EXTRACTION_CATEGORIES } from "@/modules/extraction/categories";
import { buildImagePrompt, describeCategory } from "./prompt";

/** 图片 Agent 的默认快照：提示词里的 role / systemPrompt / outputRequirements 取自默认文案。 */
const AGENT: AgentSnapshot = {
  agentType: "image",
  enabled: true,
  name: AGENT_DEFAULTS.image.name,
  gatewayId: "gateway-1",
  protocol: "magpie-mcp",
  baseUrl: "https://example.com",
  modelId: "image-model",
  role: AGENT_DEFAULTS.image.role,
  systemPrompt: AGENT_DEFAULTS.image.systemPrompt,
  outputRequirements: AGENT_DEFAULTS.image.outputRequirements,
};

/** 可判定的几何词（MKACG-1000）：同类纹理提取流水线的四份独立来源一致使用这几组。 */
const GEOMETRY_PHRASES = [
  "orthographic",
  "zero perspective",
  "zero foreshortening",
  "exactly horizontal or vertical",
  "no shadows",
] as const;

function prompt(category: string, material: string | null = null) {
  return buildImagePrompt({ agents: AGENT, category, material, extraPrompt: null });
}

/** 提取提示词拼装（docs/prd/05 SHOULD、MKACG-1000、ADR 0014 第 2 节）。 */
describe("提取提示词拼装", () => {
  it("AC-PROMPT-1 两类提示词都含五组可判定的几何词，且不含「铺满画面」", () => {
    for (const definition of EXTRACTION_CATEGORIES) {
      const text = prompt(definition.value);
      for (const phrase of GEOMETRY_PHRASES) {
        expect(text, `${definition.value} 的提示词缺少「${phrase}」`).toContain(phrase);
      }
      expect(text, `${definition.value} 的提示词仍命令模型铺满画面`).not.toContain("铺满画面");
    }
  });

  it("AC-PROMPT-2 图案的提示词带正面平视、保持长宽比、不拉伸", () => {
    const text = prompt("pattern");
    expect(text).toContain("图案——");
    expect(text).toContain(describeCategory("pattern"));
    expect(text).toContain("正面平视");
    expect(text).toContain("长宽比");
    expect(text).toContain("不拉伸");
  });

  it("AC-PROMPT-3 有材质描述时拼成 `Material:` 段，并排在输出要求之前", () => {
    const text = prompt("pattern", "深灰色织物，表面有细密斜纹");

    expect(text).toContain("Material: 深灰色织物，表面有细密斜纹");
    expect(text.indexOf("Material: ")).toBeLessThan(text.indexOf("输出要求："));
  });

  it("AC-PROMPT-3 没有材质描述时整段跳过，不留空标题", () => {
    for (const material of [null, "", "   "]) {
      const text = prompt("pattern", material);
      expect(text).not.toContain("Material:");
    }
  });

  it("空字段整段跳过：补充要求为空时不留「补充要求：」标题", () => {
    const text = buildImagePrompt({
      agents: AGENT,
      category: "pattern",
      material: null,
      extraPrompt: "   ",
    });

    expect(text).not.toContain("补充要求：");
    expect(text).toContain("输出要求：");
  });

  it("提示词里不再有「提取要求」段（ADR 0014 第 4 节：新流程没有这个选择项）", () => {
    expect(prompt("pattern")).not.toContain("提取要求：");
  });

  it("认不出的类别 key 原样交给模型，不编造描述", () => {
    expect(describeCategory("legacy-key")).toBe("legacy-key");
    expect(prompt("legacy-key")).toContain("提取目标：legacy-key");
  });
});
