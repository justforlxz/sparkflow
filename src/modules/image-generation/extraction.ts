/**
 * 提取处理器（docs/prd/12 MUST 2、MUST 2b / 2c / 2d、ADR 0014 第 2 节）：
 * 选中的原图 × 选中的类别，逐类**先判定再提取**。
 *
 * 边界：
 * 1. 提取粒度 = 运行 × 类别：一次运行最多产出「1 张平面图 + 每个类别一张产物」，
 *    `progress.total` 就是「1 + 类别数」；
 * 2. **两段式**：每个类别先调视觉模型判定「这张图里有没有这个目标」，判定不存在就记 `skipped`
 *    并保存模型原话，**不发起图生图**（MUST NOT 跳过判定直接提取，会产生幻觉素材）；
 * 3. 单项失败不丢弃其它项：有产出的照常交出，失败项连同原因一起交出去（整体记 partial）；
 * 4. `model` 只取自 Agent 快照；快照里没有就省略，不自造模型名；
 * 5. 输出比例跟随参考图（`deriveExtractionSize`），不再固定 1024×1536；
 * 6. 图生图前先向视觉模型要一句材质描述，作为 `Material:` 段拼进提示词；拿不到就跳过该段、
 *    **不阻断**提取（MKACG-1000、AC-PROMPT-3）；
 * 7. 落盘与写库不在这里（提取模块的 runner 负责），本文件只交图片、跳过项与失败清单；
 * 8. 新通道（REST + `watermark:false`）出图本身不带水印，**不再做裁切后处理**（MKACG-1008
 *    AC-REST-3）：那一步会无条件裁掉底部 10% 再用采样色补回，属真实内容损失。
 *    `watermark.ts` 与它的安全检测保留为兜底，只在单测显式注入时才执行。
 *
 * 第一段（融合）在本文件开头跑：先把这次选中的 2 到 5 张原图读图写成一段描述、再按描述重绘成
 * 一张平面图（`fusion.ts`）；失败即整次运行失败，不进入下面的逐类派生（AC-14-4）。
 * 第二段（派生）的重绘参考**只有平面图**，不再看任何一张原图（AC-14-5.2）；每张产物都要做
 * 四方连续判定，结论随产物一起交回（AC-14-7.6、AC-14-8.1）。
 */
import { logger } from "@/lib/logger";
import { StageError } from "@/lib/job-failure";
import type { VisionAnalyzer } from "@/modules/gateway/vision";
import type { ImageGenerator } from "./adapters/types";
import { compressForReferenceImage, readImageDimensions } from "./compress";
import { describeStageFailure } from "./failure";
import { buildContactSheet, fuseSources, type FusionInput } from "./fusion";
import { buildMaterialPrompt, parseMaterialDescription } from "./material";
import { buildImagePrompt } from "./prompt";
import { resolveImageGenerator, resolveVisionAnalyzer } from "./service";
import { buildExistencePrompt, deriveExtractionSize, parseExistenceVerdict } from "./vision-judgment";
import { WATERMARK_NOTES, type WatermarkRemovalResult } from "./watermark";
import { IMAGE_ERROR_CODES } from "./adapters/types";
import { EXTRACTION_ERROR_CODES, LIBRARY_COPY } from "@/modules/extraction/constants";
import { evaluateSeamOfBuffer, type SeamResult } from "@/modules/extraction/seamless";
import type {
  ExtractedImage,
  ExtractionContext,
  ExtractionFailure,
  ExtractionHandler,
  ExtractionOutcome,
  ExtractionSkip,
  FlatImage,
  SourceAssetRef,
} from "@/modules/extraction/types";

export interface ExtractionHandlerDeps {
  /** 单测注入：跳过网关密钥查询与真实上游。 */
  generator?: ImageGenerator;
  /**
   * 单测注入：两段式判定用的视觉客户端。`null` 表示没有可用的理解网关。
   * 不传时按 `GENERATION_ADAPTER` 现取（mock 模式给脚本化的假实现）。
   */
  vision?: VisionAnalyzer | null;
  /** 单测注入：跳过 sharp，直接把原图字节当成 base64 用。 */
  compress?: (bytes: Buffer) => Promise<string>;
  /** 单测注入：跳过 sharp，把选中的原图直接当成一张拼图交给融合。 */
  montage?: (sources: readonly Buffer[]) => Promise<Buffer>;
  /**
   * 单测注入：产物去水印的后处理。**默认不注入** —— 新通道（REST + `watermark:false`）
   * 出图本身不带水印，裁切后处理默认不执行（MKACG-1008 AC-REST-3）。
   * 注入了就照注入的做：抛错不阻断提取，调用方保留原图、记 warn、把素材标成「未去水印」
   * （AC-WM-4）。
   */
  watermark?: (bytes: Buffer) => Promise<WatermarkRemovalResult>;
  /**
   * 单测注入：跳过 sharp 的四方连续判定。判定口径本身由 `seamless.test.ts` 锁；
   * 不传时用 `evaluateSeamOfBuffer` 读产物的真实像素（AC-14-7.6）。
   */
  seam?: (bytes: Buffer) => Promise<SeamResult>;
  /** 单测注入：跳过 sharp，直接给出原图像素尺寸。 */
  readSize?: (bytes: Buffer) => Promise<{ width: number; height: number }>;
}

function errorCodeOf(error: unknown): string {
  return error instanceof StageError ? error.code : EXTRACTION_ERROR_CODES.jobFailed;
}

/**
 * 下一个类别：全部轮完时返回 null（调用方会把「正在处理」留在最后一格，
 * 运行进终态时由终态写入清空）。
 */
function nextCategory(categories: readonly string[], index: number): string | null {
  return categories[index + 1] ?? null;
}

/** 按勾选顺序取原图：只处理本次运行勾选的，不处理整个资源夹。 */
function selectedAssets(context: ExtractionContext): SourceAssetRef[] {
  const byId = new Map(context.collection.assets.map((asset) => [asset.id, asset]));
  const selected: SourceAssetRef[] = [];
  for (const assetId of context.sourceAssetIds) {
    const asset = byId.get(assetId);
    // 原图在运行排队期间被解除关联：跳过这一张，不编造占位素材。
    if (asset) selected.push(asset);
  }
  return selected;
}

/**
 * 第一段：问视觉模型「这张图里有没有这个目标」。
 *
 * 没有理解网关、上游报错、回复里没有「存在 / 不存在」的结论，都按失败处理 ——
 * 猜一个结论的代价是产出一张不存在的图案，比失败更糟（ADR 0014 第 2 节）。
 */
async function judgeExistence(
  vision: VisionAnalyzer | null,
  image: string,
  category: string,
  signal: AbortSignal,
): Promise<{ exists: boolean; reason: string }> {
  if (!vision) {
    throw new StageError(
      EXTRACTION_ERROR_CODES.visionFailed,
      "没有配置图片理解网关（magpie-vision），无法判定目标是否存在；请到设置页添加该网关",
    );
  }

  let text: string;
  try {
    text = await vision.analyzeImage({ image, prompt: buildExistencePrompt(category) }, { signal });
  } catch (error) {
    // 视觉客户端的消息已经是中文可读说明（`VisionError`），原样交给失败清单。
    throw new StageError(
      EXTRACTION_ERROR_CODES.visionFailed,
      error instanceof Error ? error.message : "图片理解网关没能完成判定",
      { cause: error },
    );
  }

  const verdict = parseExistenceVerdict(text);
  if (!verdict) {
    throw new StageError(
      EXTRACTION_ERROR_CODES.visionFailed,
      `${LIBRARY_COPY.undecidedVerdict}（模型原话：${text.trim().slice(0, 200)}）`,
    );
  }
  return verdict;
}

/**
 * 两段式提示词的第一段：问视觉模型要一句材质描述（MKACG-1000）。
 *
 * 与判定不同，**拿不到就跳过整段**：没有理解网关、上游报错、回复空白都只记一条日志，
 * 返回 `null`，图生图照常发起（AC-PROMPT-3）。判定失败必须记失败，因为那会产出幻觉素材；
 * 材质描述缺失只是少一句补充说明，不值得让一条本来能成的素材失败。
 */
async function describeMaterial(
  vision: VisionAnalyzer | null,
  image: string,
  category: string,
  signal: AbortSignal,
): Promise<string | null> {
  if (!vision) return null;

  try {
    const text = await vision.analyzeImage(
      { image, prompt: buildMaterialPrompt(category) },
      { signal },
    );
    return parseMaterialDescription(text);
  } catch (error) {
    // 只记「哪个类别、什么原因」，绝不记 base64 与密钥（docs/prd/05 MUST 9）。
    logger.warn("材质描述没拿到，跳过该段", {
      category,
      reason: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** 一次去水印的结果：`bytes` 是要落盘的字节，`removed`/`note` 原样写进素材记录。 */
interface WatermarkOutcome {
  bytes: Buffer;
  removed: boolean;
  note: string | null;
}

/**
 * 出图后、入库前去一次上游水印（MKACG-1004）。新通道下**默认不调用**（MKACG-1008）：
 *
 * 三种结局都不阻断提取：
 * - 去掉了：用处理后的字节，`note` 为空；
 * - 安全检测拒绝（主体已进入底部条带）：保留原图，带上原因（AC-WM-3）；
 * - 后处理抛错（解码失败、格式不受支持）：保留原图，带上原因并记 warn（AC-WM-4）。
 *
 * 只记「哪个类别、什么原因」，绝不记图片字节与密钥（docs/prd/05 MUST 9）。
 */
async function removeWatermark(
  bytes: Buffer,
  remove: (source: Buffer) => Promise<WatermarkRemovalResult>,
  item: { category: string },
): Promise<WatermarkOutcome> {
  try {
    const result = await remove(bytes);
    if (result.removed) return { bytes: result.bytes, removed: true, note: null };
    logger.warn("产物没有去掉上游水印，已保留原图", {
      ...item,
      reason: result.note,
      subjectRatio: result.subjectRatio,
    });
    return { bytes, removed: false, note: result.note };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn("去水印后处理失败，已保留原图", { ...item, reason });
    return { bytes, removed: false, note: WATERMARK_NOTES.failed(reason) };
  }
}

/** 本次运行的重绘参考：压缩后的 `data:` URL 与按长宽比推导的输出尺寸，各分类共用。 */
interface PreparedSource {
  /** 传给上游的 `data:` URL。 */
  image: string;
  /** 上游输出尺寸（`1536x1024`），按参考图的真实长宽比推导。 */
  size: string;
}

/** 压缩一张参考图并推导上游输出尺寸。 */
async function prepareSource(
  bytes: Buffer,
  compress: (source: Buffer) => Promise<string>,
  readSize: (source: Buffer) => Promise<{ width: number; height: number }>,
): Promise<PreparedSource> {
  const [dimensions, image] = await Promise.all([readSize(bytes), compress(bytes)]);
  return { image, size: deriveExtractionSize(dimensions.width, dimensions.height) };
}

/**
 * 四方连续判定：读产物本身的像素，不许写死常量或估算（AC-14-7.6）。
 *
 * 判定失败**不阻断**提取：产物已经生成、能下载，只是没有判定结论（两列为空）。
 * 让一次解码异常把已经拿到的产物丢掉，比「没有判定」更糟（AC-14-8.1：判定不通过也保留产物）。
 */
async function judgeSeam(
  bytes: Buffer,
  item: { category: string },
  evaluate: (source: Buffer) => Promise<SeamResult>,
): Promise<SeamResult | null> {
  try {
    return await evaluate(bytes);
  } catch (error) {
    // 只记「哪个类别、什么原因」，绝不记图片字节与密钥（docs/prd/05 MUST 9）。
    logger.warn("四方连续判定失败，产物保留但没有判定结论", {
      ...item,
      reason: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * 跑第一段：融合（读图写描述 → 按描述重绘 → 平面图）。
 *
 * 被中止（超时、服务停止）时按超时收场，其余失败原样上抛 —— 码已经是 `FUSION_FAILED`，
 * runner 会把它写进运行的失败记录，并且不写入任何素材（AC-14-4.1 ~ 4.3）。
 */
async function runFusion(context: ExtractionContext, input: FusionInput): Promise<FlatImage> {
  try {
    return await fuseSources(input);
  } catch (error) {
    if (context.signal.aborted) {
      throw new StageError(EXTRACTION_ERROR_CODES.timeout, "提取已中止，停止继续调用");
    }
    throw error;
  }
}

/**
 * 逐类提取：每个类别只带一个目标，处理完一项写一次进度，
 * 界面据此显示「正在提取 第 k/N 项」。
 */
export async function extractImages(
  context: ExtractionContext,
  deps: ExtractionHandlerDeps = {},
): Promise<ExtractionOutcome> {
  const assets = selectedAssets(context);
  const categories = context.categories;
  if (assets.length === 0) {
    throw new StageError(
      EXTRACTION_ERROR_CODES.jobFailed,
      "本次勾选的原图都已经不在资源夹里，无法提取；请重新勾选后发起",
    );
  }
  if (categories.length === 0) {
    throw new StageError(EXTRACTION_ERROR_CODES.jobFailed, "没有选择任何类别，无法提取");
  }

  const generator = deps.generator ?? (await resolveImageGenerator(context.agent));
  const vision = deps.vision !== undefined ? deps.vision : await resolveVisionAnalyzer(context.extraPrompt);
  const compress = deps.compress ?? compressForReferenceImage;
  const readSize = deps.readSize ?? readImageDimensions;
  // 裁切后处理默认关掉：REST + watermark:false 的产物本身没有水印（MKACG-1008 AC-REST-3）。
  const watermark = deps.watermark ?? null;
  // 四方连续判定读产物本身的像素（AC-14-7.6）：默认实现走 sharp，单测可注入。
  const evaluateSeam = deps.seam ?? evaluateSeamOfBuffer;
  const model = context.agent.modelId ?? null;
  // 融合一项 + 派生各项（ADR 0014 第 2 节）。
  const total = 1 + categories.length;

  const images: ExtractedImage[] = [];
  const failures: ExtractionFailure[] = [];
  const skipped: ExtractionSkip[] = [];
  let done = 0;

  // 融合要把这次选中的全部原图一起看：逐张读，不把整个资源夹的图片一次性载入内存。
  const sourceBytes: Buffer[] = [];
  for (const asset of assets) {
    sourceBytes.push((await context.readSourceImage(asset.id)).bytes);
  }

  // 第一格是融合：此时还没有「正在处理的类别」，界面据此把这一格显示成融合的进度。
  await context.reportProgress({ done, total }, null);

  // 融合的重绘参考是原图：输出比例按第一张原图的真实长宽比推导（MUST 2d）。
  const prepared = await prepareSource(sourceBytes[0], compress, readSize);

  // 第一段：读图写描述 → 按描述重绘 → 平面图。失败即整次运行失败，不进入派生（AC-14-4）。
  const flatImage = await runFusion(context, {
    sources: sourceBytes,
    generator,
    vision,
    compress,
    montage: deps.montage ?? buildContactSheet,
    size: prepared.size,
    model,
    signal: context.signal,
  });

  // 第二段的参考是平面图本身（AC-14-5.2）：判定、材质描述与重绘都只认它，不再看任何一张原图。
  // 输出比例同样跟随平面图（MUST 2d）：平面图已经是俯视、无透视的成品比例。
  const derivation = await prepareSource(flatImage.bytes, compress, readSize);
  done = 1;
  // 融合做完，界面开始显示「正在处理的类别」，同一次运行里其余格子仍是「等待中」。
  await context.reportProgress({ done, total }, categories[0] ?? null);

  for (const [index, category] of categories.entries()) {
    // 运行被中止（超时、服务停止）时不再继续下一项：否则要等 N 次上游超时。
    if (context.signal.aborted) {
      throw new StageError(EXTRACTION_ERROR_CODES.timeout, "提取已中止，停止继续调用");
    }

    try {
      // 第一段：判定目标是否存在。不存在就记 skipped，不消耗生图调用（MUST 2b、AC-LIB-11）。
      const verdict = await judgeExistence(vision, derivation.image, category, context.signal);
      if (!verdict.exists) {
        skipped.push({ category, reason: verdict.reason });
      } else {
        // 图生图之前先要一句材质描述，拿不到就跳过该段，不阻断（AC-PROMPT-3）。
        const material = await describeMaterial(vision, derivation.image, category, context.signal);
        // 第二段：判定存在才发起图生图，提示词按该类别描述拼装。
        const prompt = buildImagePrompt({
          agents: context.agent,
          category,
          material,
          extraPrompt: context.extraPrompt,
        });
        const generated = await generator.generate(
          { prompt, image: derivation.image, size: derivation.size, model },
          { signal: context.signal },
        );

        const first = generated[0];
        if (!first) {
          throw new StageError(
            IMAGE_ERROR_CODES.rejected,
            `上游没有返回「${category}」的提取图`,
          );
        }
        // 产物本身没有水印（REST + watermark:false），默认原样入库；
        // 只有单测显式注入后处理时才走裁切（AC-REST-3、AC-WM-3、AC-WM-4）。
        const removal: WatermarkOutcome = watermark
          ? await removeWatermark(first.bytes, watermark, { category })
          : { bytes: first.bytes, removed: true, note: null };
        // 四方连续判定读的是**要落盘的那份字节**（AC-14-7.6）；判定不通过也保留产物（AC-14-8.1）。
        const seam = await judgeSeam(removal.bytes, { category }, evaluateSeam);

        images.push({
          ...first,
          bytes: removal.bytes,
          watermarkRemoved: removal.removed,
          watermarkNote: removal.note,
          category,
          sortOrder: index + 1,
          seamScore: seam?.score ?? null,
          seamPass: seam?.pass ?? null,
        });
      }
    } catch (error) {
      if (context.signal.aborted) {
        throw new StageError(EXTRACTION_ERROR_CODES.timeout, "提取已中止，停止继续调用");
      }
      const code = errorCodeOf(error);
      const message = describeStageFailure(error);
      failures.push({ category, code, message });
      // 上游原文已在适配器记过日志；这里补「哪个类别、哪个码」，
      // 绝不记 base64 与密钥（docs/prd/05 MUST 9）。
      logger.warn("单项提取失败", {
        category,
        code,
        reason: error instanceof Error ? error.message : String(error),
      });
    }

    done += 1;
    // 一项做完就写进度，并把「正在处理」指向下一格：界面上的「处理中」随之换位（AC-PROG-2）。
    // 最后一格做完后仍指向它，直到运行进终态时清空 —— 运行期间始终恰好一格「处理中」。
    await context.reportProgress({ done, total }, nextCategory(categories, index) ?? category);
  }

  logger.info("提取调用完成", {
    model,
    total,
    succeeded: images.length,
    skipped: skipped.length,
    failed: failures.length,
  });

  return { images, failures, skipped, flatImage };
}

/**
 * 造一个提取处理器。
 * `deps` 只给单测注入假适配器用；线上用默认参数，按 `GENERATION_ADAPTER` 选适配器。
 */
export function createExtractionHandler(deps: ExtractionHandlerDeps = {}): ExtractionHandler {
  return {
    run: (context) => extractImages(context, deps),
  };
}
