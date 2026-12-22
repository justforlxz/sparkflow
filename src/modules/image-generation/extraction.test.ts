import { describe, expect, it, vi } from "vitest";
import type { AgentSnapshot } from "@/modules/agent-config/snapshot";
import { EXTRACTION_ERROR_CODES } from "@/modules/extraction/constants";
import type {
  ExtractionContext,
  ExtractionProgress,
  SourceAssetRef,
} from "@/modules/extraction/types";
import type { SeamResult } from "@/modules/extraction/seamless";
import { findCategory } from "@/modules/extraction/categories";
import type { VisionAnalyzer } from "@/modules/gateway/vision";
import { StageError } from "@/lib/job-failure";
import type { GenerateImageInput, ImageGenerator } from "./adapters/types";
import { extractImages } from "./extraction";
import { FUSION_DESCRIBE_MARK, FUSION_REDRAW_MARK } from "./fusion";
import { MATERIAL_PROMPT_MARK } from "./material";
import { MOCK_SCRIPT_HINTS } from "./mock-script";

const AGENT: AgentSnapshot = {
  agentType: "image",
  enabled: true,
  name: "图片提取 Agent",
  gatewayId: "gateway-1",
  protocol: "magpie-mcp",
  baseUrl: "https://example.com",
  modelId: "image-model",
  role: "提取师",
  systemPrompt: "只做提取",
  outputRequirements: "每类各出一张",
};

const ASSETS: SourceAssetRef[] = [
  { id: "asset-1", fileName: "a.png", mimeType: "image/png" },
  { id: "asset-2", fileName: "b.png", mimeType: "image/png" },
];

const ORIGINAL_BYTES = Buffer.from("src");

/**
 * 融合重绘交回的平面图字节（AC-14-3.3）。
 * 派生阶段的参考图必须是它，**不是**任何一张原图（AC-14-5.2）—— 两者字节不同，断言才分得开。
 */
const FLAT_BYTES = Buffer.from("flat");

/** 假视觉在融合读图时给的描述：固定一句，供断言「重绘的提示词带着它」。 */
const FUSION_DESCRIPTION = "方形桌垫，深灰底色，中央一只白色卡通猫";

interface Counted extends ImageGenerator {
  calls: GenerateImageInput[];
}

function countingGenerator(failAt?: number): Counted {
  const calls: GenerateImageInput[] = [];
  return {
    calls,
    async generate(input) {
      calls.push(input);
      if (failAt !== undefined && calls.length === failAt) {
        throw new StageError("UPSTREAM_REJECTED", "上游不接受这个模型");
      }
      return [{ bytes: FLAT_BYTES, mimeType: "image/png", width: 1536, height: 1024 }];
    },
  };
}

/**
 * 融合的重绘调用与派生阶段的生图调用分开数：融合必占 1 次（AC-14-3.2），
 * 派生的次数等于类别数（AC-14-5.3）。
 */
function fusionCalls(generator: Counted): GenerateImageInput[] {
  return generator.calls.filter((call) => call.prompt.includes(FUSION_REDRAW_MARK));
}

function derivationCalls(generator: Counted): GenerateImageInput[] {
  return generator.calls.filter((call) => !call.prompt.includes(FUSION_REDRAW_MARK));
}

/**
 * 假视觉判定：默认每个类别都「存在」；`absent` 里的类别 key 回「不存在」。
 * 记录每次判定的提示词，用来断言判定确实发生在图生图之前。
 *
 * 按 `presenceQuestion` 认类别（MUST 2b-1：判定问的是主体存不存在，不是产物形态）。
 */
interface CountedVision extends VisionAnalyzer {
  /** 判定问法的提示词（不含材质描述那一类）。 */
  prompts: string[];
  /** 材质描述的提示词：与判定分开记，用来断言「先判定、再要材质描述」。 */
  materialPrompts: string[];
  /** 融合读图的提示词（MKACG-1051）：与类别判定分开记。 */
  fusionPrompts: string[];
  /** 融合读图给出的描述：固定一句，供断言「重绘按描述来」。 */
  fusionDescription: string;
  /** 每次调用拿到的参考图：用来断言派生只读平面图（AC-14-5.2）。 */
  images: string[];
}

function vision(
  absent: readonly string[] = [],
  options: { materialFails?: boolean } = {},
): CountedVision {
  const prompts: string[] = [];
  const materialPrompts: string[] = [];
  const fusionPrompts: string[] = [];
  const images: string[] = [];
  return {
    prompts,
    materialPrompts,
    fusionPrompts,
    images,
    fusionDescription: FUSION_DESCRIPTION,
    async analyzeImage(input) {
      images.push(input.image);
      // 融合第一段（MKACG-1051）：单独记，不占类别判定的序号。
      if (input.prompt.includes(FUSION_DESCRIBE_MARK)) {
        fusionPrompts.push(input.prompt);
        return FUSION_DESCRIPTION;
      }
      // 材质描述是另一类调用（MKACG-1000）：单独记，不占判定序号。
      if (input.prompt.includes(MATERIAL_PROMPT_MARK)) {
        materialPrompts.push(input.prompt);
        if (options.materialFails) throw new Error("图片理解网关返回 500");
        return "深灰色织物，表面有细密斜纹";
      }
      prompts.push(input.prompt);
      const missing = absent.some((value) => {
        const question = findCategory(value)?.presenceQuestion;
        return question !== undefined && input.prompt.includes(question);
      });
      return missing ? "不存在：画面里没有这个目标" : "存在：目标位于画面中央";
    },
  };
}

function context(
  categories: readonly string[],
  progress: ExtractionProgress[] = [],
  extraPrompt: string | null = null,
  currentCategories: Array<string | null> = [],
): ExtractionContext {
  return {
    runId: "run-1",
    collectionId: "collection-1",
    categories,
    sourceAssetIds: ["asset-1", "asset-2"],
    extraPrompt,
    agent: AGENT,
    collection: {
      id: "collection-1",
      platform: null,
      sourceTitle: null,
      sourceBody: null,
      assets: ASSETS,
    },
    signal: new AbortController().signal,
    readSourceImage: async () => ({ bytes: ORIGINAL_BYTES, mimeType: "image/png" }),
    reportProgress: async (value, currentCategory) => {
      progress.push(value);
      currentCategories.push(currentCategory);
    },
  };
}

/** 单测注入：跳过 sharp，直接给出固定的原图尺寸（3:2）。 */
const readSize = async () => ({ width: 900, height: 600 });
/**
 * 单测注入：跳过 sharp，把「原图拼图」与「平面图」压成两个不同的 `data:` URL。
 * 两者必须可区分，否则断言不出派生读的是平面图还是原图（AC-14-5.2）。
 */
const SHEET_REFERENCE = "data:image/jpeg;base64,SHEET=";
const FLAT_REFERENCE = "data:image/jpeg;base64,FLAT=";
const compress = async (source: Buffer) =>
  source.equals(FLAT_BYTES) ? FLAT_REFERENCE : SHEET_REFERENCE;
/** 单测注入：跳过 sharp，把选中的原图直接当成一张拼图交给融合。 */
const montage = async (_sources: readonly Buffer[]) => Buffer.from("sheet");

/** 单测注入：默认「去水印成功且字节不变」，只给需要断言后处理三种结局的用例用。 */
const watermark = async (bytes: Buffer) => ({
  bytes,
  removed: true,
  note: null,
  subjectRatio: 0,
});

/**
 * 单测注入：四方连续判定给一个固定结论。
 * 判定本身（读真实像素、阈值口径）由 `src/modules/extraction/seamless.test.ts` 锁，
 * 这里只锁「处理器把产物的字节交给判定、把结论记到产物上」（AC-14-7.6）。
 */
const seam = async (): Promise<SeamResult> => ({ score: 0.4, pass: true });

/**
 * 生产默认值：**不注入**去水印后处理 —— 新通道（REST + `watermark:false`）出图本身没有水印，
 * 裁切默认不执行（MKACG-1008 AC-REST-3）。
 */
function deps(generator: ImageGenerator, absent: readonly string[] = []) {
  return { generator, vision: vision(absent), compress, readSize, montage, seam };
}

/** 提取粒度 = 运行 × 类别（ADR 0014 第 2 节、AC-14-5.3、AC-14-5.4）。 */
describe("提取处理器", () => {
  it("两类各出一次图，进度 total = 1（融合）+ 2", async () => {
    const generator = countingGenerator();
    const progress: ExtractionProgress[] = [];

    const outcome = await extractImages(context(["pattern", "texture"], progress), deps(generator));

    // 融合 1 次 + 每个类别 1 次（AC-14-3.2、AC-14-5.3）。
    expect(fusionCalls(generator)).toHaveLength(1);
    expect(derivationCalls(generator)).toHaveLength(2);
    expect(outcome.images).toHaveLength(2);
    expect(outcome.failures).toEqual([]);
    expect(outcome.skipped).toEqual([]);
    // 融合 1 项 + 2 个类别：进度走到 3/3。
    expect(progress.at(-1)).toEqual({ done: 3, total: 3 });
    expect(outcome.images.map((image) => image.category).sort()).toEqual(["pattern", "texture"]);
  });

  it("进度写入同时带出「正在处理的类别」：随处理顺序前移（MKACG-999）", async () => {
    const generator = countingGenerator();
    const progress: ExtractionProgress[] = [];
    const currentCategories: Array<string | null> = [];

    await extractImages(
      context(["pattern", "texture"], progress, null, currentCategories),
      deps(generator),
    );

    // 第 1 格是融合（此时没有「正在处理的类别」），之后先指向第一类、每做完一类指向下一类；
    // 最后一类做完仍指向它，运行进终态时才清空（运行期间始终恰好一格「处理中」）。
    expect(currentCategories).toEqual([null, "pattern", "texture", "texture"]);
  });

  it("单项失败不中断其他项：其余照常交出，失败项带可读原因（AC-LIB-2）", async () => {
    const generator = countingGenerator(3);
    const progress: ExtractionProgress[] = [];

    const outcome = await extractImages(context(["pattern", "texture"], progress), deps(generator));

    // 第 1 次是融合，第 3 次是第 2 个类别（texture）：3 次调用都发生了，但只留下 1 条产出。
    expect(generator.calls).toHaveLength(3);
    expect(outcome.images).toHaveLength(1);
    expect(outcome.failures).toHaveLength(1);
    expect(outcome.failures[0]).toMatchObject({
      category: "texture",
      code: "UPSTREAM_REJECTED",
    });
    // 融合 1 项 + 2 个类别：失败项也算处理完，进度照样走到 3/3。
    expect(progress.at(-1)).toEqual({ done: 3, total: 3 });
  });

  it("生图提示词按类别拼装：带 promptDescription 与补充要求，不带界面说明", async () => {
    const generator = countingGenerator();
    await extractImages(context(["pattern"], [], "mock:强调耐用"), deps(generator));

    const [derivation] = derivationCalls(generator);
    const prompt = derivation?.prompt ?? "";
    expect(prompt).toContain("图案");
    // 只有 `promptDescription`（给模型的产物形态描述）进生图提示词（MUST 2b-1、AC-PROMPT-6）。
    expect(prompt).toContain(findCategory("pattern")?.promptDescription);
    expect(prompt).not.toContain(findCategory("pattern")?.description);
    expect(prompt).toContain("补充要求：mock:强调耐用");
    // 派生阶段的重绘参考是融合出来的平面图，不是任何一张原图（AC-14-5.2）。
    expect(derivation?.image).toBe(FLAT_REFERENCE);
  });

  it("尺寸按原图长宽比推导：3:2 原图请求 1536x1024（AC-LIB-13）", async () => {
    const generator = countingGenerator();
    await extractImages(context(["pattern"]), deps(generator));

    expect(derivationCalls(generator)[0]?.size).toBe("1536x1024");
  });

  it("判定为不存在：记 skipped、保存模型原话、不发起图生图（AC-LIB-11）", async () => {
    const generator = countingGenerator();
    const progress: ExtractionProgress[] = [];

    const outcome = await extractImages(
      context(["texture"], progress),
      deps(generator, ["texture"]),
    );

    // 关键断言：判定为不存在就不发起图生图（融合那 1 次不算派生的调用）。
    expect(derivationCalls(generator)).toHaveLength(0);
    expect(fusionCalls(generator)).toHaveLength(1);
    expect(outcome.images).toEqual([]);
    expect(outcome.failures).toEqual([]);
    expect(outcome.skipped).toHaveLength(1);
    expect(outcome.skipped[0]).toMatchObject({
      category: "texture",
      reason: "不存在：画面里没有这个目标",
    });
    // 跳过的条目也算处理完：进度照常推进。
    // 融合 1 项 + 跳过的 1 个类别：两项都算处理完，进度走到 2/2。
    expect(progress.at(-1)).toEqual({ done: 2, total: 2 });
  });

  it("先判定再提取：每个类别都先问一次视觉模型，存在时才调图生图", async () => {
    const generator = countingGenerator();
    const judge = vision(["texture"]);

    const outcome = await extractImages(context(["pattern", "texture"]), {
      generator,
      vision: judge,
      compress,
      readSize,
      montage,
    });

    // 2 个类别 = 2 次判定；只有 pattern 发起图生图（融合那 1 次重绘不算派生）。
    expect(judge.prompts).toHaveLength(2);
    expect(derivationCalls(generator)).toHaveLength(1);
    expect(fusionCalls(generator)).toHaveLength(1);
    expect(outcome.skipped.map((skip) => skip.category)).toEqual(["texture"]);
    // 判定提示词要求模型用固定的两个词回答。
    expect(judge.prompts[0]).toContain("只回答「存在」或「不存在」");
    // 判定问的是平面图里有没有主体，不是产物形态（MUST 2b-1、AC-LIB-16）。
    expect(judge.prompts[0]).toContain(findCategory("pattern")?.presenceQuestion);
    expect(judge.prompts[0]).not.toContain(findCategory("pattern")?.promptDescription);
    // 判定为不存在的类别不发起材质描述：只有 pattern 要了描述（AC-PROMPT-3）。
    expect(judge.materialPrompts).toHaveLength(1);
    expect(judge.materialPrompts[0]).toContain(MATERIAL_PROMPT_MARK);
  });

  it("AC-PROMPT-3 判定存在后先要一句材质描述，作为 Material 段拼进生图提示词", async () => {
    const generator = countingGenerator();
    const judge = vision();

    await extractImages(context(["pattern"]), {
      generator,
      vision: judge,
      compress,
      readSize,
      montage,
    });

    expect(judge.materialPrompts).toHaveLength(1);
    const prompt = derivationCalls(generator)[0]?.prompt ?? "";
    expect(prompt).toContain("Material: 深灰色织物，表面有细密斜纹");
    // 材质描述排在输出要求之前：先说清是什么材质，再说按哪种要求处理。
    expect(prompt.indexOf("Material: ")).toBeLessThan(prompt.indexOf("输出要求："));
  });

  it("AC-PROMPT-3 材质描述失败不阻断提取：该段缺席，素材照常产出", async () => {
    const generator = countingGenerator();
    const judge = vision([], { materialFails: true });

    const outcome = await extractImages(context(["pattern"]), {
      generator,
      vision: judge,
      compress,
      readSize,
      montage,
    });

    // 关键断言：拿不到描述只是少一段提示词，不记失败、不影响产出。
    expect(judge.materialPrompts).toHaveLength(1);
    expect(outcome.failures).toEqual([]);
    expect(outcome.images).toHaveLength(1);
    expect(derivationCalls(generator)).toHaveLength(1);
    for (const call of derivationCalls(generator)) {
      expect(call.prompt).not.toContain("Material:");
    }
  });

  it("没有可用的理解网关：融合读图就失败，不跳过读图直接重绘", async () => {
    const generator = countingGenerator();

    // 融合的第一步就是读图：没有理解网关时整次运行以 FUSION_FAILED 结束（AC-14-4.1）。
    await expect(
      extractImages(context(["pattern"]), {
        generator,
        vision: null,
        compress,
        readSize,
        montage,
      }),
    ).rejects.toMatchObject({
      code: EXTRACTION_ERROR_CODES.fusionFailed,
      message: expect.stringContaining("magpie-vision"),
    });
    // 一次上游调用都没发生：没有描述就不重绘。
    expect(generator.calls).toHaveLength(0);
  });

  it("判定回复里没有「存在 / 不存在」：如实失败，不替模型下结论", async () => {
    const generator = countingGenerator();
    const outcome = await extractImages(context(["pattern"]), {
      generator,
      vision: { analyzeImage: async () => "看起来像是有的" },
      compress,
      readSize,
      montage,
    });

    // 融合读图把那句话当成描述（非空）走完了，但每个类别的判定都拿不到结论：如实记失败、不发起图生图。
    expect(derivationCalls(generator)).toHaveLength(0);
    expect(outcome.failures[0]?.code).toBe(EXTRACTION_ERROR_CODES.visionFailed);
    expect(outcome.failures[0]?.message).toContain("看起来像是有的");
  });

  it("勾选的原图都已被移除：直接失败，不调上游", async () => {
    const generator = countingGenerator();
    const base = context(["pattern"]);

    await expect(
      extractImages(
        { ...base, sourceAssetIds: ["gone"], collection: { ...base.collection, assets: ASSETS } },
        deps(generator),
      ),
    ).rejects.toMatchObject({ code: EXTRACTION_ERROR_CODES.jobFailed });
    expect(generator.calls).toHaveLength(0);
  });

  it("被中止时不再继续下一项：不把剩下所有上游超时都等一遍", async () => {
    const controller = new AbortController();
    const generator = countingGenerator();
    const base = context(["pattern", "texture"]);
    const slowGenerator: ImageGenerator = {
      async generate(input) {
        await generator.generate(input);
        controller.abort();
        return [{ bytes: FLAT_BYTES, mimeType: "image/png" }];
      },
    };

    await expect(
      extractImages(
        { ...base, signal: controller.signal },
        { generator: slowGenerator, vision: vision(), compress, readSize, montage, watermark },
      ),
    ).rejects.toMatchObject({ code: EXTRACTION_ERROR_CODES.timeout });
    // 中止发生在融合那一次重绘之后：派生一项都没开始。
    expect(generator.calls).toHaveLength(1);
  });

  it("mock 适配器的脚本标记能驱动单项失败", async () => {
    // 标记本身与用例共用一份常量：改一处即可。
    expect(MOCK_SCRIPT_HINTS.failImageAt).toBe("mock:fail-image-at");
    expect(MOCK_SCRIPT_HINTS.visionAbsentAll).toBe("mock:vision-absent-all");
  });

  it("进度从这个运行的 total 起步，先写 done = 0", async () => {
    const progress: ExtractionProgress[] = [];
    await extractImages(context(["pattern", "texture"], progress), deps(countingGenerator()));
    expect(progress[0]).toEqual({ done: 0, total: 3 });
  });

  it("不发任何文案请求：提取处理器只依赖出图适配器", async () => {
    // 用调用计数锁住：一次提取只调图片生成 —— 融合 1 次 + 每个类别 1 次（2 个类别 = 3 次）。
    const generator = vi.fn(countingGenerator().generate);
    await extractImages(context(["pattern", "texture"]), {
      generator: { generate: generator },
      vision: vision(),
      compress,
      readSize,
      montage,
      watermark,
    });
    expect(generator).toHaveBeenCalledTimes(3);
  });
});

/**
 * 第一段：融合（MKACG-1051、ADR 0014 第 2 节）—— 多张原图 → 一张平面图，之后才派生。
 * 提示词与串行顺序由 `fusion.test.ts` 单独锁住；这里只锁「处理器怎么把它接进去」。
 */
describe("融合先于派生（AC-14-3、AC-14-4）", () => {
  it("AC-14-3.2 先读图写描述、再重绘，然后才按类别处理", async () => {
    const generator = countingGenerator();
    const judge = vision();

    const outcome = await extractImages(context(["pattern", "texture"]), {
      generator,
      vision: judge,
      compress,
      readSize,
      montage,
    });

    // 视觉那边：1 次融合读图 + 2 次类别判定，融合在前。
    expect(judge.fusionPrompts).toHaveLength(1);
    expect(judge.prompts).toHaveLength(2);
    // 图生图那边：第 1 次是融合的重绘，后面 2 次才是派生。
    expect(fusionCalls(generator)).toHaveLength(1);
    expect(generator.calls[0]?.prompt).toContain(FUSION_REDRAW_MARK);
    expect(derivationCalls(generator)).toHaveLength(2);
    // 重绘的提示词带着视觉给出的那段描述。
    expect(generator.calls[0]?.prompt).toContain(judge.fusionDescription);
    expect(outcome.failures).toEqual([]);
  });

  it("AC-14-3.3 融合产物随结果交回：字节与类型就是重绘那张图", async () => {
    const outcome = await extractImages(context(["pattern"]), deps(countingGenerator()));

    expect(outcome.flatImage.mimeType.startsWith("image/")).toBe(true);
    expect(outcome.flatImage.bytes.equals(FLAT_BYTES)).toBe(true);
    expect(outcome.flatImage).toMatchObject({ width: 1536, height: 1024 });
  });

  it("AC-14-3.1 融合看到全部选中原图：2 张都进拼图，提示词逐张点名", async () => {
    const received: Array<readonly Buffer[]> = [];
    const judge = vision();

    await extractImages(context(["pattern"]), {
      generator: countingGenerator(),
      vision: judge,
      compress,
      readSize,
      montage: async (sources) => {
        received.push(sources);
        return Buffer.from("sheet");
      },
    });

    expect(received[0]).toHaveLength(2);
    expect(judge.fusionPrompts[0]).toContain("原图 1");
    expect(judge.fusionPrompts[0]).toContain("原图 2");
  });

  it("AC-14-4.1 视觉读图抛错：整次运行 FUSION_FAILED，不再按类别调上游", async () => {
    const generator = countingGenerator();
    const failing: VisionAnalyzer = {
      async analyzeImage(input) {
        if (input.prompt.includes(FUSION_DESCRIBE_MARK)) {
          throw new Error("图片理解网关返回 500");
        }
        return "存在：目标位于画面中央";
      },
    };

    await expect(
      extractImages(context(["pattern", "texture"]), {
        generator,
        vision: failing,
        compress,
        readSize,
        montage,
      }),
    ).rejects.toMatchObject({ code: EXTRACTION_ERROR_CODES.fusionFailed });
    // 关键断言：派生一次都没发起（融合读图失败就不重绘）。
    expect(generator.calls).toHaveLength(0);
  });

  it("AC-14-4.2 重绘抛错：整次运行 FUSION_FAILED，派生不发图", async () => {
    // 第 1 次图生图调用就是融合的重绘：让它失败。
    const generator = countingGenerator(1);

    await expect(
      extractImages(context(["pattern", "texture"]), deps(generator)),
    ).rejects.toMatchObject({ code: EXTRACTION_ERROR_CODES.fusionFailed });
    expect(generator.calls).toHaveLength(1);
    expect(fusionCalls(generator)).toHaveLength(1);
    expect(derivationCalls(generator)).toHaveLength(0);
  });
});

/**
 * 第二段：派生（MKACG-1052、ADR 0014 第 2 节）—— 从平面图派生 `pattern` / `texture`。
 *
 * 这一组锁三件事：
 * 1. 派生的**输入是平面图**（AC-14-5.2），判定、材质描述与重绘都只认它；
 * 2. 视觉判定为不存在时该类**不发起图生图**（AC-14-6.1）；
 * 3. 每张产物都要做**四方连续判定**，结论随产物交回（AC-14-7.6），判定失败不丢产物（AC-14-8.1）。
 */
describe("派生链路（AC-14-5.2、AC-14-6.1、AC-14-7.6、AC-14-8.1、AC-14-9.1）", () => {
  it("AC-14-5.2 派生调图生图传的是平面图，不是任何一张原图", async () => {
    const generator = countingGenerator();
    const judge = vision();

    await extractImages(context(["pattern", "texture"]), {
      generator,
      vision: judge,
      compress,
      readSize,
      montage,
      seam,
    });

    // 融合那 1 次重绘的参考是原图拼图；派生的 2 次重绘的参考都是平面图。
    expect(fusionCalls(generator).map((call) => call.image)).toEqual([SHEET_REFERENCE]);
    expect(derivationCalls(generator).map((call) => call.image)).toEqual([
      FLAT_REFERENCE,
      FLAT_REFERENCE,
    ]);
    // 平面图与任何一张原图都不同：上面的断言不可能是「碰巧相等」。
    expect(FLAT_REFERENCE).not.toBe(SHEET_REFERENCE);
    // 判定与材质描述同样只读平面图（"这张平面图上有没有…" 问的就是它）：
    // 融合读图看的是拼图，之后两个类别各两次调用（判定 + 材质描述）都只看平面图。
    expect(judge.images).toEqual([
      SHEET_REFERENCE,
      FLAT_REFERENCE,
      FLAT_REFERENCE,
      FLAT_REFERENCE,
      FLAT_REFERENCE,
    ]);
  });

  it("AC-14-6.1 判定为不存在的类别一次图生图都不发起，存在的照常出图", async () => {
    const generator = countingGenerator();
    const judge = vision(["texture"]);

    const outcome = await extractImages(context(["pattern", "texture"]), {
      generator,
      vision: judge,
      compress,
      readSize,
      montage,
      seam,
    });

    // 两个类别各判定一次，但只有判定存在的 pattern 发起派生重绘（融合那 1 次不算）。
    expect(judge.prompts).toHaveLength(2);
    expect(derivationCalls(generator)).toHaveLength(1);
    expect(outcome.images.map((image) => image.category)).toEqual(["pattern"]);
    expect(outcome.skipped.map((skip) => skip.category)).toEqual(["texture"]);
  });

  it("AC-14-9.1 只重跑 pattern：图生图只调用一次", async () => {
    const generator = countingGenerator();

    const outcome = await extractImages(context(["pattern"]), deps(generator));

    expect(derivationCalls(generator)).toHaveLength(1);
    expect(outcome.images.map((image) => image.category)).toEqual(["pattern"]);
  });

  it("AC-14-7.6 四方连续判定读产物本身的字节，结论随产物交回", async () => {
    const generator = countingGenerator();
    const evaluated: Buffer[] = [];

    const outcome = await extractImages(context(["pattern", "texture"]), {
      ...deps(generator),
      seam: async (bytes) => {
        evaluated.push(bytes);
        return { score: 7.5, pass: false };
      },
    });

    // 每张产物判定一次，判定拿到的就是产物要落盘的字节。
    expect(evaluated).toHaveLength(2);
    for (const bytes of evaluated) expect(bytes.equals(FLAT_BYTES)).toBe(true);
    for (const image of outcome.images) {
      expect(image).toMatchObject({ seamScore: 7.5, seamPass: false });
    }
  });

  it("AC-14-8.1 判定失败不丢产物：产物照常交回，只是没有判定结论", async () => {
    const outcome = await extractImages(context(["pattern"]), {
      ...deps(countingGenerator()),
      seam: async () => {
        throw new Error("输入缓冲区不是受支持的图片");
      },
    });

    // 产物已经生成、能下载：不能因为判定没跑成就把它丢掉。
    expect(outcome.failures).toEqual([]);
    expect(outcome.images).toHaveLength(1);
    expect(outcome.images[0]).toMatchObject({ seamScore: null, seamPass: null });
  });
});

/**
 * 去水印后处理（MKACG-1004、MKACG-1008）：**注入时才执行**，三种结局都不阻断提取。
 * 后处理本身的行为由 `watermark.test.ts` 覆盖；这里只锁处理器怎么用它、怎么标注素材。
 */
describe("去水印后处理（MKACG-1004、MKACG-1008）", () => {
  it("AC-REST-3 默认不执行裁切：产物字节与上游给的完全一致，标成不含水印", async () => {
    const plain = await extractImages(context(["pattern"]), deps(countingGenerator()));

    expect(plain.failures).toEqual([]);
    expect(plain.images).toHaveLength(1);
    for (const image of plain.images) {
      // 字节没有被裁过、也没有被补边：与适配器交出的字节一致。
      expect(image.bytes.equals(FLAT_BYTES)).toBe(true);
      expect(image.watermarkRemoved).toBe(true);
      expect(image.watermarkNote).toBeNull();
    }
  });

  it("AC-WM-3 安全检测拒绝时：原图字节照常交出，标成未去水印并带上原因", async () => {
    const reason = "未去水印：底部 10% 条带里主体像素占 80.0%，裁掉会切掉主体，已保留原图";

    const outcome = await extractImages(context(["pattern"]), {
      ...deps(countingGenerator()),
      watermark: async (bytes) => ({
        bytes,
        removed: false,
        note: reason,
        subjectRatio: 0.8,
      }),
    });

    expect(outcome.failures).toEqual([]);
    expect(outcome.images).toHaveLength(1);
    for (const image of outcome.images) {
      expect(image.watermarkRemoved).toBe(false);
      expect(image.watermarkNote).toBe(reason);
      // 产物仍是上游给的原图：没有被换成处理后的字节。
      expect(image.bytes.equals(FLAT_BYTES)).toBe(true);
    }
  });

  it("AC-WM-4 后处理抛错时：提取仍成功，产物是原图，标成未去水印并写明原因", async () => {
    const outcome = await extractImages(context(["pattern", "texture"]), {
      ...deps(countingGenerator()),
      watermark: async () => {
        throw new Error("输入缓冲区不是受支持的图片");
      },
    });

    expect(outcome.failures).toEqual([]);
    expect(outcome.images).toHaveLength(2);
    for (const image of outcome.images) {
      expect(image.watermarkRemoved).toBe(false);
      expect(image.watermarkNote).toContain("未去水印");
      expect(image.watermarkNote).toContain("后处理失败");
      expect(image.bytes.equals(FLAT_BYTES)).toBe(true);
    }
  });

  it("去水印成功时：落库用的是处理后的字节，注明已去掉水印", async () => {
    const processed = Buffer.from("processed-png");

    const outcome = await extractImages(context(["pattern"]), {
      ...deps(countingGenerator()),
      watermark: async () => ({ bytes: processed, removed: true, note: null, subjectRatio: 0 }),
    });

    expect(outcome.images).toHaveLength(1);
    for (const image of outcome.images) {
      expect(image.bytes.equals(processed)).toBe(true);
      expect(image.watermarkRemoved).toBe(true);
      expect(image.watermarkNote).toBeNull();
    }
  });

  it("后处理只对成功产出的条目调用：判定为不存在的不处理", async () => {
    const processed: Buffer[] = [];

    const outcome = await extractImages(context(["pattern"]), {
      ...deps(countingGenerator(), ["pattern"]),
      watermark: async (bytes) => {
        processed.push(bytes);
        return { bytes, removed: true, note: null, subjectRatio: 0 };
      },
    });

    // 1 个类别，全部判定为不存在：一件产物都没有，也就没有后处理。
    expect(outcome.images).toEqual([]);
    expect(outcome.skipped).toHaveLength(1);
    expect(processed).toEqual([]);
  });
});
