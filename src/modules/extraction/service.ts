/**
 * 提取运行与素材库的业务层：8 个端点里与「AI 处理 / 素材库」相关的部分都调用这里
 * （docs/prd/12-asset-library.md、docs/adr/0014-两段式提取-融合成平面图再派生.md）。
 *
 * 边界：
 * 1. 发起提取前依次校验「资源夹存在、有原图、勾选的原图属于它」「张数在 2 到 5 之间」
 *    「类别可选」与「图片 Agent 就绪」；任一不满足都不写运行记录。
 * 2. 提取只依赖图片 Agent：别的动作没配置好不该挡住「AI 处理」（MUST 1：两个动作互不依赖）。
 * 3. `progress.total` 在创建时就算成「1（融合）+ 类别数」，接口立即给得出这个数。
 */
import { AppError } from "@/lib/errors";
import { requireAgentSnapshotOf } from "@/modules/agent-config/service";
import { requireEnabled } from "@/modules/feature-flags/service";
import { listGatewayViews } from "@/modules/gateway/service";
import { getCollection, collectionExists } from "@/modules/media-collection/service";
import { scaleImage } from "@/modules/media-collection/thumbnails";
import { EXTRACTION_ACTIVE_STATUSES } from "./constants";
import { EXTRACTION_CATEGORIES, findCategory } from "./categories";
import * as repo from "./repo";
import type { CreateExtractionInput } from "./schema";
import { assertSourceCount } from "./source-count";
import { mimeTypeOfStorageKey, readLibraryFile, removeLibraryFile } from "./storage";
import type { ExtractionProgress } from "./types";
import { toExtractionRunView, toLibraryView, type ExtractionRunView, type LibraryView } from "./view";

export interface LibraryBytes {
  bytes: Buffer;
  mimeType: string;
}

/** 勾选的原图必须都属于这个资源夹：去重后原样保留用户勾选顺序。 */
function normalizeSourceAssetIds(
  input: readonly string[],
  collectionAssetIds: readonly string[],
): string[] {
  const owned = new Set(collectionAssetIds);
  const unique = [...new Set(input.map((id) => id.trim()).filter((id) => id.length > 0))];
  for (const assetId of unique) {
    if (!owned.has(assetId)) {
      throw AppError.validationFailed("勾选的原图里有一张不属于这个资源夹，请刷新页面后重试");
    }
  }
  // 张数在归属校验之后判定：不属于本夹的 id 先按「无效」报，不混进张数口径。
  assertSourceCount(unique.length);
  return unique;
}

/** 类别必须来自登记表：`pattern` / `texture` 两类之外一律拒绝。 */
function normalizeCategories(input: readonly string[]): string[] {
  const unique = [...new Set(input.map((value) => value.trim()).filter((value) => value.length > 0))];
  if (unique.length === 0) {
    throw AppError.validationFailed("至少选择一个类别");
  }
  for (const value of unique) {
    if (!findCategory(value)) {
      const allowed = EXTRACTION_CATEGORIES.map((category) => category.label).join(" / ");
      throw AppError.validationFailed(`类别无效，请选择：${allowed}`);
    }
  }
  return unique;
}

/**
 * 发起提取（`POST /api/collections/[id]/extractions`）：只写库并立即返回，执行交给 worker。
 * 图片 Agent 未就绪时抛 `CONFLICT` + `AGENT_NOT_READY`，且不产生运行记录。
 */
export async function createExtraction(
  collectionId: string,
  input: CreateExtractionInput,
): Promise<ExtractionRunView> {
  // 功能关闭时必须在入口拦下，不产生任何运行记录（docs/prd/10 MUST 2、AC-10-4）。
  await requireEnabled("image-to-image");

  const collection = await getCollection(collectionId);
  if (collection.assetCount < 1) {
    throw AppError.validationFailed("资源夹没有原始图片，不能发起 AI 处理");
  }

  const sourceAssetIds = normalizeSourceAssetIds(
    input.sourceAssetIds,
    collection.assets.map((asset) => asset.id),
  );
  const categories = normalizeCategories(input.categories);

  // 只校验图片 Agent：别的动作没配好不该挡住「AI 处理」（MUST 1：两个动作互不依赖）。
  await requireAgentSnapshotOf(await listGatewayViews(), "image");

  const progress: ExtractionProgress = {
    done: 0,
    // 融合一项 + 派生各项（ADR 0014 第 2 节）。
    total: 1 + categories.length,
  };

  const run = await repo.createRun({
    collectionId,
    categories,
    sourceAssetIds,
    extraPrompt: input.extraPrompt ?? null,
    progress,
  });

  // 创建接口的响应一定是「刚排队」的初始状态，不会因为 worker 抢跑而变成 running。
  return toExtractionRunView(run);
}

/** 提取运行列表：按创建时间倒序，含进度与失败原因（`GET .../extractions`）。 */
export async function listExtractionRuns(collectionId: string): Promise<ExtractionRunView[]> {
  if (!(await collectionExists(collectionId))) throw AppError.notFound("资源夹不存在");
  const runs = await repo.listRunsByCollection(collectionId);
  return runs.map(toExtractionRunView);
}

/**
 * 素材库：按类别分组（`GET .../library`）。
 *
 * 同时取「判定为不存在」的条目：它们不是素材（`total` 不计），但要在组内显示判定依据（AC-LIB-11）。
 */
export async function listLibrary(collectionId: string): Promise<LibraryView> {
  await getCollection(collectionId);
  const [assets, skipped] = await Promise.all([
    repo.listLibraryByCollection(collectionId),
    repo.listSkippedItemsByCollection(collectionId),
  ]);
  return toLibraryView(assets, skipped);
}

/**
 * 删除一张素材（`DELETE /api/library/[assetId]`，PRD 12 MAY）：
 * 只删素材与磁盘文件；引用它的文案版本保留 id，界面显示「已删除素材」（MUST 4）。
 */
export async function deleteLibraryAsset(assetId: string): Promise<void> {
  const deleted = await repo.deleteLibraryAsset(assetId);
  if (!deleted) throw AppError.notFound("素材不存在");
  // 只删这一张的文件：同一次运行里的其它素材不受影响。磁盘清理尽力而为，文件不在了也算成功。
  await removeLibraryFile(deleted.storageKey);
}

/**
 * 鉴权读取一条运行的融合平面图（记录详情与第二步预览）。
 * 平面图不是素材：它挂在 `extraction_run.flat_image_key` 上，没有类别，也没有 library_asset 行。
 */
export async function getRunFlatImage(runId: string): Promise<LibraryBytes> {
  const run = await repo.findRunById(runId);
  if (!run?.flatImageKey) throw AppError.notFound("平面图不存在");

  return {
    bytes: await readLibraryFile(run.flatImageKey),
    mimeType: mimeTypeOfStorageKey(run.flatImageKey),
  };
}

/**
 * 删除一条提取记录（`DELETE /api/collections/[id]/extractions/[runId]`）：
 * 运行、条目与素材由外键级联删除，磁盘上的素材与平面图一并清理。
 *
 * 三道保护：
 * 1. 记录必须存在，且确实属于路径里的资源夹（`collectionId`）；
 * 2. 排队/执行中的运行不许删 —— worker 已经写盘，随后写库会外键失败，
 *    磁盘上留下 `library-assets/<runId>/` 孤儿目录（与 `assertCollectionMutable` 同一口径）；
 * 3. 删除按 storage_key 清理磁盘，平面图也一起清。
 */
export async function deleteExtractionRun(
  runId: string,
  collectionId: string,
): Promise<void> {
  const run = await repo.findRunById(runId);
  if (!run || run.collectionId !== collectionId) throw AppError.notFound("提取记录不存在");
  if ((EXTRACTION_ACTIVE_STATUSES as readonly string[]).includes(run.status)) {
    throw new AppError("CONFLICT", "提取还在进行中，等它跑完再删除这条记录", {
      details: { code: "EXTRACTION_BUSY", status: run.status },
    });
  }

  const deleted = await repo.deleteRun(runId);
  if (!deleted) throw AppError.notFound("提取记录不存在");
  for (const storageKey of deleted.storageKeys) await removeLibraryFile(storageKey);
  if (deleted.flatImageKey) await removeLibraryFile(deleted.flatImageKey);
}

/** 鉴权读取素材图片；`width` 有值时当场缩放成缩略图。 */
export async function getLibraryImage(assetId: string, width?: number): Promise<LibraryBytes> {
  const asset = await repo.findLibraryAsset(assetId);
  if (!asset) throw AppError.notFound("图片不存在");

  const original = await readLibraryFile(asset.storageKey);
  const bytes = width ? await scaleImage(original, width) : original;
  return { bytes, mimeType: asset.mimeType };
}

/* ---------- 供资源夹与工作台使用的计数（不读本模块的表） ---------- */

export async function countCollectionUsage(collectionId: string): Promise<repo.ExtractionUsage> {
  return repo.countCollectionUsage(collectionId);
}

/** 工作台「待创作」：还没有任何素材的资源夹数（docs/prd/09 MUST 1）。 */
export async function countDraftCollections(): Promise<number> {
  return repo.countCollectionsWithoutLibrary();
}
