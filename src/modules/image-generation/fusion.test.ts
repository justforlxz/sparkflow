import { describe, expect, it, vi } from "vitest";
import { StageError } from "@/lib/job-failure";
import { EXTRACTION_ERROR_CODES } from "@/modules/extraction/constants";
import type { VisionAnalyzer } from "@/modules/gateway/vision";
import type { GenerateImageInput, ImageGenerator } from "./adapters/types";
import {
  FUSION_DESCRIBE_MARK,
  FUSION_REDRAW_MARK,
  buildContactSheet,
  buildFusionDescribePrompt,
  buildFusionRedrawPrompt,
  fuseSources,
  type FusionInput,
} from "./fusion";

/** 与线上一致的输入两段：原图字节 → 拼图 → 压缩成 `data:` URL。 */
const SOURCES = [Buffer.from("src-1"), Buffer.from("src-2"), Buffer.from("src-3")];
const SHEET = Buffer.from("sheet");
const REFERENCE = "data:image/jpeg;base64,U0hFRVQ=";
const DESCRIPTION = "方形桌垫，深灰底色，中央一只白色卡通猫，四周一圈细斜纹";

const compress = async () => REFERENCE;
const montage = async () => SHEET;

interface Call {
  kind: "vision" | "image";
  prompt: string;
  image: string;
}

/** 记录调用顺序与参数的假实现：视觉与出图共用一个调用日志，顺序才断言得出来。 */
function harness(options: {
  description?: string;
  visionFails?: boolean;
  imageFails?: boolean;
  noImage?: boolean;
} = {}) {
  const calls: Call[] = [];
  const vision: VisionAnalyzer = {
    async analyzeImage(input) {
      calls.push({ kind: "vision", prompt: input.prompt, image: input.image });
      if (options.visionFails) throw new Error("图片理解网关返回 500");
      return options.description ?? DESCRIPTION;
    },
  };
  const imageCalls: GenerateImageInput[] = [];
  const generator: ImageGenerator = {
    async generate(input) {
      calls.push({ kind: "image", prompt: input.prompt, image: input.image });
      imageCalls.push(input);
      if (options.imageFails) throw new StageError("UPSTREAM_REJECTED", "上游不接受这个模型");
      if (options.noImage) return [];
      return [{ bytes: Buffer.from("flat-png"), mimeType: "image/png", width: 1536, height: 1024 }];
    },
  };
  return { calls, imageCalls, vision, generator };
}

function input(parts: ReturnType<typeof harness>, overrides: Partial<FusionInput> = {}): FusionInput {
  return {
    sources: SOURCES,
    generator: parts.generator,
    vision: parts.vision,
    compress,
    montage,
    size: "1536x1024",
    model: "image-model",
    signal: new AbortController().signal,
    ...overrides,
  };
}

describe("AC-14-3.1 融合提示词（拼装）", () => {
  it("读图提示词点名全部原图，并写明俯视、无透视、整张平摊", () => {
    const prompt = buildFusionDescribePrompt(3);

    // 全部原图引用：每一张都被点名，与拼图的排列一一对应。
    expect(prompt).toContain("原图 1");
    expect(prompt).toContain("原图 2");
    expect(prompt).toContain("原图 3");
    expect(prompt).not.toContain("原图 4");
    expect(prompt).toContain("从左到右、从上到下");
    // 几何要求写死在提示词里。
    expect(prompt).toContain("俯视");
    expect(prompt).toContain("无透视");
    expect(prompt).toContain("整张平摊");
  });

  it("重绘提示词带描述与同一条几何要求", () => {
    const prompt = buildFusionRedrawPrompt(DESCRIPTION);

    expect(prompt).toContain(DESCRIPTION);
    expect(prompt).toContain("俯视");
    expect(prompt).toContain("无透视");
    expect(prompt).toContain("整张平摊");
  });

  it("两段提示词都不含类别字样：融合不被某一类产物形态带偏", () => {
    const prompts = [buildFusionDescribePrompt(2), buildFusionRedrawPrompt(DESCRIPTION)];

    for (const prompt of prompts) {
      for (const word of ["图案", "纹理", "pattern", "texture"]) {
        expect(prompt).not.toContain(word);
      }
    }
  });
});

describe("AC-14-3.2 串行：先视觉、后图生图，各 1 次", () => {
  it("调用顺序是读图 → 重绘，两边各 1 次", async () => {
    const parts = harness();

    await fuseSources(input(parts));

    expect(parts.calls.map((call) => call.kind)).toEqual(["vision", "image"]);
  });

  it("读图与重绘都用同一张拼图，重绘的提示词带视觉给出的描述", async () => {
    const parts = harness();

    await fuseSources(input(parts));

    expect(parts.calls[0]?.prompt).toContain(FUSION_DESCRIBE_MARK);
    expect(parts.calls[0]?.prompt).toContain("原图 3");
    // 重绘用的是「按描述重绘」的提示词，并且描述原样带进去。
    expect(parts.calls[1]?.prompt).toContain(FUSION_REDRAW_MARK);
    expect(parts.calls[1]?.prompt).toContain(DESCRIPTION);
    // 两边看到的都是拼图压缩出来的同一张参考图。
    expect(parts.calls.map((call) => call.image)).toEqual([REFERENCE, REFERENCE]);
    // 尺寸与模型按调用方给的传下去，不自造。
    expect(parts.imageCalls[0]).toMatchObject({ size: "1536x1024", model: "image-model" });
  });

  it("把选中的全部原图交给拼图，不丢任何一张", async () => {
    const parts = harness();
    const received: Array<readonly Buffer[]> = [];

    await fuseSources(
      input(parts, {
        montage: async (sources) => {
          received.push(sources);
          return SHEET;
        },
      }),
    );

    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(SOURCES);
  });
});

describe("AC-14-3.3 融合产出", () => {
  it("交回上游给的那张平面图与它的类型、尺寸", async () => {
    const parts = harness();

    const flat = await fuseSources(input(parts));

    expect(flat.bytes.equals(Buffer.from("flat-png"))).toBe(true);
    expect(flat.mimeType.startsWith("image/")).toBe(true);
    expect(flat).toMatchObject({ width: 1536, height: 1024 });
  });
});

describe("AC-14-4.1 AC-14-4.2 融合失败即整次运行失败", () => {
  it("AC-14-4.1 视觉模型抛错：FUSION_FAILED，且不发起图生图", async () => {
    const parts = harness({ visionFails: true });
    const generate = vi.spyOn(parts.generator, "generate");

    await expect(fuseSources(input(parts))).rejects.toMatchObject({
      name: "StageError",
      code: EXTRACTION_ERROR_CODES.fusionFailed,
    });
    expect(generate).not.toHaveBeenCalled();
    expect(parts.calls.map((call) => call.kind)).toEqual(["vision"]);
  });

  it("AC-14-4.2 图生图抛错：FUSION_FAILED，没有平面图交出去", async () => {
    const parts = harness({ imageFails: true });

    await expect(fuseSources(input(parts))).rejects.toMatchObject({
      code: EXTRACTION_ERROR_CODES.fusionFailed,
    });
    // 读图发生了一次、重绘发生了一次：失败发生在第二段。
    expect(parts.calls.map((call) => call.kind)).toEqual(["vision", "image"]);
  });

  it("视觉端什么都不回：按失败处理，不拿空描述去重绘", async () => {
    const parts = harness({ description: "   " });

    await expect(fuseSources(input(parts))).rejects.toMatchObject({
      code: EXTRACTION_ERROR_CODES.fusionFailed,
    });
    expect(parts.calls.map((call) => call.kind)).toEqual(["vision"]);
  });

  it("上游没返回图片：按失败处理", async () => {
    const parts = harness({ noImage: true });

    await expect(fuseSources(input(parts))).rejects.toMatchObject({
      code: EXTRACTION_ERROR_CODES.fusionFailed,
    });
  });

  it("没有可用的理解网关：直接失败，不许跳过读图去重绘", async () => {
    const parts = harness();

    await expect(fuseSources(input(parts, { vision: null }))).rejects.toMatchObject({
      code: EXTRACTION_ERROR_CODES.fusionFailed,
      message: expect.stringContaining("magpie-vision"),
    });
    expect(parts.calls).toHaveLength(0);
  });

  it("原图不足 2 张：直接失败，不调上游", async () => {
    const parts = harness();

    await expect(fuseSources(input(parts, { sources: [Buffer.from("only-one")] }))).rejects.toMatchObject({
      code: EXTRACTION_ERROR_CODES.fusionFailed,
    });
    expect(parts.calls).toHaveLength(0);
  });

  it("拼图失败：FUSION_FAILED，不调上游", async () => {
    const parts = harness();

    await expect(
      fuseSources(
        input(parts, {
          montage: async () => {
            throw new Error("图片解码失败");
          },
        }),
      ),
    ).rejects.toMatchObject({ code: EXTRACTION_ERROR_CODES.fusionFailed });
    expect(parts.calls).toHaveLength(0);
  });
});

describe("拼图实现（默认走 sharp）", () => {
  it("2 张原图并排拼成一张，逐格放进固定大小的格子", async () => {
    const { default: sharp } = await import("sharp");
    const red = await sharp({ create: { width: 40, height: 20, channels: 3, background: "#ff0000" } })
      .png()
      .toBuffer();
    const blue = await sharp({ create: { width: 20, height: 40, channels: 3, background: "#0000ff" } })
      .png()
      .toBuffer();

    const sheet = await buildContactSheet([red, blue]);
    const { width, height } = await sharp(sheet).metadata();

    // 2 张并排 2 列 1 行，每格 768，不裁切（原始长宽比留在格子里）。
    expect(width).toBe(768 * 2);
    expect(height).toBe(768);
  });
});
