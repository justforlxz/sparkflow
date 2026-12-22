/**
 * 第一段：融合（ADR 0014 第 2 节、AC-14-3、AC-14-4）—— 多张手机照片合成一张俯视平面图。
 *
 * 过程固定为两步，各调用上游一次：
 * 1. 视觉模型读图，写下一段描述（`buildFusionDescribePrompt`）；
 * 2. 图生图按这段描述重绘，交回一张平面图（`buildFusionRedrawPrompt`）。
 *
 * 为什么先拼成一张拼图再读图：两个上游客户端（`analyze_image` / `generate_image`）每次调用只收
 * **一张**图，而 ADR 0014 要求融合只调一次视觉模型、只调一次图生图（AC-14-3.2）。把选中的
 * 2 到 5 张原图按顺序拼成一张（从左到右、从上到下依次是原图 1 … 原图 N）之后，这一次调用就能
 * 看到全部原图（AC-14-3.1「包含全部原图引用」），重绘也拿到了全部像素。
 *
 * 提示词固定在这里（ADR 0014 第 4 节：融合怎么做由提示词固定，没有用户可选项），
 * 并且**不含任何类别字样**：融合是第二段之前的事，不该被某一类的产物形态带偏（AC-14-3.1）。
 *
 * 失败即整次运行失败（AC-14-4.1 ~ 4.3）：没有平面图，第二段无从谈起。
 */
import sharp from "sharp";
import { StageError } from "@/lib/job-failure";
import { EXTRACTION_ERROR_CODES, MIN_SOURCE_ASSETS } from "@/modules/extraction/constants";
import type { FlatImage } from "@/modules/extraction/types";
import type { VisionAnalyzer } from "@/modules/gateway/vision";
import type { ImageGenerator } from "./adapters/types";
import { IMAGE_FAILURE_FALLBACK_COPY } from "./failure";

/** 读图那一步的提示词标记：用例与 mock 适配器据此认出「这是融合的第一段」。 */
export const FUSION_DESCRIBE_MARK = "融合读图";

/** 重绘那一步的提示词标记：用例与 mock 适配器据此认出「这是融合的第二段」。 */
export const FUSION_REDRAW_MARK = "融合重绘";

/** 拼图每一格的长边（像素）。拼图只给模型看，不必保留原图分辨率。 */
export const CONTACT_SHEET_CELL_EDGE = 768;

/** 融合失败的可读说明（写进 `extraction_run.error.message`）。 */
export const FUSION_ERROR_COPY = {
  noVision:
    "没有配置图片理解网关（magpie-vision），无法读图写出描述；请到设置页添加该网关",
  emptyDescription: "视觉模型没有给出任何描述，无法据此重绘平面图",
  noImage: "上游没有返回平面图",
  notEnoughSources: (count: number) =>
    `融合至少要 ${MIN_SOURCE_ASSETS} 张原图，本次只有 ${count} 张，请重新勾选后发起`,
  describeStep: "融合读图",
  redrawStep: "融合重绘",
  montageStep: "原图拼图",
} as const;

/**
 * 第一段的提示词：让视觉模型把全部原图当成同一件印刷实物，写一段可据此重绘的描述。
 *
 * 逐张点名「原图 1 … 原图 N」，与拼图里从左到右、从上到下的排列一一对应；
 * 要求里写明最终目标是俯视、无透视、整张平摊的平面图，模型才知道描述里该保留什么。
 */
export function buildFusionDescribePrompt(sourceCount: number): string {
  const references = Array.from({ length: sourceCount }, (_, index) => `原图 ${index + 1}`).join("、");
  return [
    `${FUSION_DESCRIBE_MARK}：这张拼图里依次排着 ${sourceCount} 张照片，从左到右、从上到下分别是 ${references}，拍的是同一件印刷实物。`,
    "最终目标：据此重绘一张俯视、无透视、整张平摊的平面图。",
    "请把它们当作同一件东西，写出一段中文描述，覆盖这几件事：",
    "1. 整体形状与长宽比；",
    "2. 表面印着什么、怎么排布（主体、位置、占比、重复单元）；",
    "3. 主要颜色与辅助颜色，各自的色相与明暗；",
    "4. 材质与表面质感（布纹、纸纹、光面、磨砂之类）；",
    "5. 只有某个角度才看得清的细节。",
    "只写描述本身，不解释、不评价照片质量。",
  ].join("\n");
}

/** 第二段的提示词：按描述重绘一张平面图，几何要求固定为俯视、无透视、整张平摊。 */
export function buildFusionRedrawPrompt(description: string): string {
  return [
    `${FUSION_REDRAW_MARK}：按下面这段描述重绘一张平面图。`,
    "要求：",
    "- 俯视视角，无透视（zero perspective），整张平摊在一个平面上；",
    "- 只画这件东西本身，不要桌面与拍摄边缘，不要阴影、高光与倒影；",
    "- 形状、颜色与排布照描述来，不添加描述里没有的内容。",
    "",
    "描述：",
    description.trim(),
  ].join("\n");
}

/** 拼图的列数：4 张以内两列（2 张并排），更多用三列。 */
function sheetColumns(count: number): number {
  return count <= 4 ? 2 : 3;
}

/**
 * 拼图的底色：纯白。用 RGB 分量而不是色值字面量 —— 颜色字面值只允许出现在 `globals.css`
 * （AC-D-1），拼图底色是图像像素，与设计变量无关。
 */
const SHEET_BACKGROUND = { r: 255, g: 255, b: 255 } as const;

/**
 * 把选中的原图按顺序拼成一张白底拼图（从左到右、从上到下）。
 *
 * 每格按比例缩放进 `CONTACT_SHEET_CELL_EDGE` 见方的格子，不裁切 —— 裁切会丢内容，
 * 而这一步的全部意义就是把原图的内容完整交给模型。
 */
export async function buildContactSheet(sources: readonly Buffer[]): Promise<Buffer> {
  if (sources.length === 0) throw new Error("没有可拼的原图");

  const columns = sheetColumns(sources.length);
  const rows = Math.ceil(sources.length / columns);
  const cells = await Promise.all(
    sources.map((bytes) =>
      sharp(bytes)
        .rotate()
        .resize({
          width: CONTACT_SHEET_CELL_EDGE,
          height: CONTACT_SHEET_CELL_EDGE,
          fit: "contain",
          background: SHEET_BACKGROUND,
        })
        .jpeg({ quality: 85 })
        .toBuffer(),
    ),
  );

  const composed = cells.map((input, index) => ({
    input,
    left: (index % columns) * CONTACT_SHEET_CELL_EDGE,
    top: Math.floor(index / columns) * CONTACT_SHEET_CELL_EDGE,
  }));

  return sharp({
    create: {
      width: columns * CONTACT_SHEET_CELL_EDGE,
      height: rows * CONTACT_SHEET_CELL_EDGE,
      channels: 3,
      background: SHEET_BACKGROUND,
    },
  })
    .composite(composed)
    .jpeg({ quality: 85 })
    .toBuffer();
}

export interface FusionInput {
  /** 本次运行选中的原图字节，顺序即「原图 1、原图 2 …」。 */
  sources: readonly Buffer[];
  generator: ImageGenerator;
  /** `null` 表示没有可用的理解网关：融合必须失败，不许跳过读图直接重绘。 */
  vision: VisionAnalyzer | null;
  /** 把图片压成上游收的 `data:` URL（线上是 JPEG，长边 ≤ 1536）。 */
  compress: (bytes: Buffer) => Promise<string>;
  /** 拼图实现；单测注入假的，线上是 `buildContactSheet`。 */
  montage: (sources: readonly Buffer[]) => Promise<Buffer>;
  /** 平面图的上游输出尺寸；由调用方按第一张原图的长宽比推导。 */
  size: string | null;
  model: string | null;
  signal: AbortSignal;
}

/** 融合这一步的失败一律记成 `FUSION_FAILED`，原因说成人话（不回显上游原文）。 */
function asFusionFailure(error: unknown, step: string): StageError {
  if (error instanceof StageError) {
    return new StageError(
      EXTRACTION_ERROR_CODES.fusionFailed,
      `${step}失败：${error.message}`,
      { cause: error },
    );
  }
  const message = error instanceof Error ? error.message.trim() : "";
  return new StageError(
    EXTRACTION_ERROR_CODES.fusionFailed,
    `${step}失败：${message.length > 0 ? message : IMAGE_FAILURE_FALLBACK_COPY}`,
    { cause: error },
  );
}

/**
 * 跑完融合第一段：读图写描述 → 按描述重绘 → 交回平面图字节。
 *
 * 视觉与重绘各调用 1 次，且顺序固定（AC-14-3.2）；任一抛错都以 `FUSION_FAILED` 结束这次运行，
 * 不再进入派生（AC-14-4.1、AC-14-4.2）。
 */
export async function fuseSources(input: FusionInput): Promise<FlatImage> {
  const count = input.sources.length;
  if (count < MIN_SOURCE_ASSETS) {
    throw new StageError(
      EXTRACTION_ERROR_CODES.fusionFailed,
      FUSION_ERROR_COPY.notEnoughSources(count),
    );
  }

  const vision = input.vision;
  if (!vision) {
    throw new StageError(EXTRACTION_ERROR_CODES.fusionFailed, FUSION_ERROR_COPY.noVision);
  }

  let sheet: Buffer;
  try {
    sheet = await input.montage(input.sources);
  } catch (error) {
    throw asFusionFailure(error, FUSION_ERROR_COPY.montageStep);
  }

  const reference = await input.compress(sheet);

  // 第一步：读图写描述。
  let description: string;
  try {
    description = (
      await vision.analyzeImage(
        { image: reference, prompt: buildFusionDescribePrompt(count) },
        { signal: input.signal },
      )
    ).trim();
  } catch (error) {
    throw asFusionFailure(error, FUSION_ERROR_COPY.describeStep);
  }
  if (description.length === 0) {
    throw new StageError(EXTRACTION_ERROR_CODES.fusionFailed, FUSION_ERROR_COPY.emptyDescription);
  }

  // 第二步：按描述重绘（串行，读完才发起重绘）。
  try {
    const generated = await input.generator.generate(
      {
        prompt: buildFusionRedrawPrompt(description),
        image: reference,
        size: input.size,
        model: input.model,
      },
      { signal: input.signal },
    );
    const flat = generated[0];
    if (!flat) {
      throw new StageError(EXTRACTION_ERROR_CODES.fusionFailed, FUSION_ERROR_COPY.noImage);
    }
    return {
      bytes: flat.bytes,
      mimeType: flat.mimeType,
      width: flat.width ?? null,
      height: flat.height ?? null,
    };
  } catch (error) {
    throw asFusionFailure(error, FUSION_ERROR_COPY.redrawStep);
  }
}
