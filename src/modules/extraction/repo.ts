/**
 * 提取运行与素材库的持久化访问（AGENTS.md 硬性规则 10：数据访问集中在这里）。
 * 这里只有查询与写入；状态流转在 `runner.ts`，业务校验在 `service.ts`。
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import type { ExtractionStore, SavedAssets } from "./store";
import {
  type ExtractionStatus,
} from "./constants";
import type {
  ExtractionErrorRecord,
  ExtractionItemInput,
  ExtractionItemRecord,
  ExtractionProgress,
  ExtractionRunRecord,
  LibraryAssetInput,
  LibraryAssetRecord,
} from "./types";

const RUN_SELECT = {
  id: true,
  collectionId: true,
  status: true,
  categories: true,
  sourceAssetIds: true,
  flatImageKey: true,
  progress: true,
  error: true,
  extraPrompt: true,
  currentCategory: true,
  createdAt: true,
  finishedAt: true,
} as const;

interface RawRunRow {
  id: string;
  collectionId: string;
  status: string;
  categories: string[];
  sourceAssetIds: string[];
  flatImageKey: string | null;
  progress: unknown;
  error: unknown;
  extraPrompt: string | null;
  currentCategory: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}

function toRunRecord(row: RawRunRow): ExtractionRunRecord {
  return {
    id: row.id,
    collectionId: row.collectionId,
    status: row.status as ExtractionStatus,
    categories: row.categories ?? [],
    sourceAssetIds: row.sourceAssetIds ?? [],
    flatImageKey: row.flatImageKey,
    progress: (row.progress as ExtractionProgress | null) ?? null,
    error: (row.error as ExtractionErrorRecord | null) ?? null,
    extraPrompt: row.extraPrompt,
    currentCategory: row.currentCategory,
    createdAt: row.createdAt,
    finishedAt: row.finishedAt,
  };
}

/** 可空的 jsonb 列：`null` 写 SQL NULL，其余按 JSON 写入。 */
function jsonOrDbNull(value: object | null): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === null ? Prisma.DbNull : (value as unknown as Prisma.InputJsonValue);
}

const LIBRARY_SELECT = {
  id: true,
  collectionId: true,
  extractionRunId: true,
  category: true,
  storageKey: true,
  fileName: true,
  mimeType: true,
  width: true,
  height: true,
  sortOrder: true,
  watermarkRemoved: true,
  watermarkNote: true,
  seamScore: true,
  seamPass: true,
  createdAt: true,
} as const;

const ITEM_SELECT = {
  id: true,
  extractionRunId: true,
  category: true,
  status: true,
  libraryAssetId: true,
  skipReason: true,
  error: true,
  seamScore: true,
  seamPass: true,
  createdAt: true,
} as const;

interface RawItemRow {
  id: string;
  extractionRunId: string;
  category: string;
  status: string;
  libraryAssetId: string | null;
  skipReason: string | null;
  error: unknown;
  seamScore: number | null;
  seamPass: boolean | null;
  createdAt: Date;
}

function toItemRecord(row: RawItemRow): ExtractionItemRecord {
  return {
    id: row.id,
    extractionRunId: row.extractionRunId,
    category: row.category,
    status: row.status as ExtractionItemRecord["status"],
    libraryAssetId: row.libraryAssetId,
    skipReason: row.skipReason,
    error: (row.error as ExtractionItemRecord["error"]) ?? null,
    seamScore: row.seamScore,
    seamPass: row.seamPass,
    createdAt: row.createdAt,
  };
}

export interface NewRunInput {
  collectionId: string;
  categories: string[];
  sourceAssetIds: string[];
  extraPrompt: string | null;
  progress: ExtractionProgress;
}

/**
 * 创建运行：状态直接是 queued，进度里的 `total` 在创建时就算好 ——
 * 接口层要立刻给得出「1 + 类别数」，不靠执行时补写。
 */
export async function createRun(input: NewRunInput): Promise<ExtractionRunRecord> {
  const row = await getDb().extractionRun.create({
    data: {
      id: randomUUID(),
      collectionId: input.collectionId,
      status: "queued",
      categories: input.categories,
      sourceAssetIds: input.sourceAssetIds,
      extraPrompt: input.extraPrompt,
      progress: input.progress as unknown as Prisma.InputJsonValue,
    },
    select: RUN_SELECT,
  });
  return toRunRecord(row as RawRunRow);
}

/** 按创建时间倒序；同一时间按 id 兜底，翻页与展示稳定。 */
export async function listRunsByCollection(collectionId: string): Promise<ExtractionRunRecord[]> {
  const rows = await getDb().extractionRun.findMany({
    where: { collectionId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: RUN_SELECT,
  });
  return (rows as RawRunRow[]).map(toRunRecord);
}

/** 按 id 取一条运行：记录详情要读它的平面图与来源原图。 */
export async function findRunById(runId: string): Promise<ExtractionRunRecord | null> {
  const row = await getDb().extractionRun.findUnique({
    where: { id: runId },
    select: RUN_SELECT,
  });
  return row ? toRunRecord(row as RawRunRow) : null;
}

/**
 * 删除一条运行（记录详情里的「删除这条记录」）：条目与素材由外键级联删除。
 * 返回被删素材与平面图的 storage_key，调用方据此清理磁盘。
 */
export async function deleteRun(
  runId: string,
): Promise<{ storageKeys: string[]; flatImageKey: string | null } | null> {
  const row = await getDb().extractionRun.findUnique({
    where: { id: runId },
    select: { flatImageKey: true, assets: { select: { storageKey: true } } },
  });
  if (!row) return null;
  await getDb().extractionRun.delete({ where: { id: runId } });
  return { storageKeys: row.assets.map((asset) => asset.storageKey), flatImageKey: row.flatImageKey };
}

/** 出队：最早的 queued 运行；条件更新即认领，并发时只有一条能把 queued 改成 running。 */
export async function claimNextRun(now: Date): Promise<ExtractionRunRecord | null> {
  void now;
  const db = getDb();
  const candidate = await db.extractionRun.findFirst({
    where: { status: "queued" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: RUN_SELECT,
  });
  if (!candidate) return null;

  const { count } = await db.extractionRun.updateMany({
    where: { id: candidate.id, status: "queued" },
    data: { status: "running" },
  });
  if (count === 0) return null;

  return toRunRecord({ ...candidate, status: "running", finishedAt: null } as RawRunRow);
}

/**
 * 进度与「正在处理的类别」只写 running 的行：终态会清空它们，迟到的写入不该复活它。
 * 两件事同一笔写入，界面看到的就是「第 k 项做完、第 k+1 项在跑」。
 */
export async function updateRunProgress(
  runId: string,
  progress: ExtractionProgress,
  currentCategory: string | null,
): Promise<number> {
  const { count } = await getDb().extractionRun.updateMany({
    where: { id: runId, status: "running" },
    data: { progress: progress as unknown as Prisma.InputJsonValue, currentCategory },
  });
  return count;
}

/**
 * 记下融合产出的平面图的 `storage_key`（ADR 0014 第 2 节）：只写 running 的行，
 * 终态之后才到的写入不该复活它。返回受影响行数，0 表示这一行已不存在或已被改判。
 */
export async function updateRunFlatImage(runId: string, flatImageKey: string): Promise<number> {
  const { count } = await getDb().extractionRun.updateMany({
    where: { id: runId, status: "running" },
    data: { flatImageKey },
  });
  return count;
}

/** 写终态并清空进度；只认 running，返回受影响行数。 */
export async function finishRun(
  runId: string,
  status: ExtractionStatus,
  error: ExtractionErrorRecord | null,
  now: Date,
): Promise<number> {
  const { count } = await getDb().extractionRun.updateMany({
    where: { id: runId, status: "running" },
    data: {
      status,
      finishedAt: now,
      error: jsonOrDbNull(error),
      progress: Prisma.DbNull,
      currentCategory: null,
    },
  });
  return count;
}

/** 服务启动时清理残留状态：running → failed，queued 保持待跑。 */
export async function failRunningRuns(
  error: ExtractionErrorRecord,
  now: Date,
): Promise<number> {
  const { count } = await getDb().extractionRun.updateMany({
    where: { status: "running" },
    data: {
      status: "failed",
      finishedAt: now,
      error: jsonOrDbNull(error),
      progress: Prisma.DbNull,
      currentCategory: null,
    },
  });
  return count;
}

/**
 * 成功的产出入库：同一批一次写入，素材与运行分开两笔（素材先到，终态后写）。
 *
 * 同一次运行的同一类别只保留最新一条（ADR 0014 第 2 节、唯一索引
 * `(extraction_run_id, category)`）：删旧行、置空旧条目引用、写新行在同一笔事务里，
 * 中途失败不会出现「旧的删了新的没写」。旧行的 `storage_key` 一并返回，调用方据此删文件。
 */
export async function saveAssets(
  runId: string,
  collectionId: string,
  assets: readonly LibraryAssetInput[],
): Promise<SavedAssets> {
  if (assets.length === 0) return { assets: [], replacedStorageKeys: [] };

  return getDb().$transaction(async (tx) => {
    const replaced = await tx.libraryAsset.findMany({
      where: {
        extractionRunId: runId,
        category: { in: assets.map((asset) => asset.category) },
      },
      select: { id: true, storageKey: true },
    });

    if (replaced.length > 0) {
      const replacedIds = replaced.map((row) => row.id);
      await tx.libraryAsset.deleteMany({ where: { id: { in: replacedIds } } });
      // 提取条目里的 `library_asset_id` 指向已删行：置空，别在库里留悬空 id。
      await tx.extractionItem.updateMany({
        where: { libraryAssetId: { in: replacedIds } },
        data: { libraryAssetId: null },
      });
    }

    const rows = await tx.libraryAsset.createManyAndReturn({
      data: assets.map((asset) => ({
        id: randomUUID(),
        collectionId,
        extractionRunId: runId,
        category: asset.category,
        storageKey: asset.storageKey,
        fileName: asset.fileName,
        mimeType: asset.mimeType,
        width: asset.width,
        height: asset.height,
        sortOrder: asset.sortOrder,
        watermarkRemoved: asset.watermarkRemoved,
        watermarkNote: asset.watermarkNote,
        seamScore: asset.seamScore,
        seamPass: asset.seamPass,
      })),
      select: LIBRARY_SELECT,
    });

    return {
      assets: rows,
      replacedStorageKeys: replaced.map((row) => row.storageKey),
    };
  });
}

/** 写这一批提取条目：三种结局各一条，一次写入（ADR 0014 第 2 节）。 */
export async function saveItems(
  runId: string,
  items: readonly ExtractionItemInput[],
): Promise<void> {
  if (items.length === 0) return;
  await getDb().extractionItem.createMany({
    data: items.map((item) => ({
      id: randomUUID(),
      extractionRunId: runId,
      category: item.category,
      status: item.status,
      libraryAssetId: item.libraryAssetId,
      skipReason: item.skipReason,
      error: jsonOrDbNull(item.error),
      seamScore: item.seamScore,
      seamPass: item.seamPass,
    })),
  });
}

/**
 * 素材库里「判定为不存在」的条目（AC-LIB-11）：界面在对应组内显示「判定为不存在」与模型原话。
 * 组内按生成时间倒序，与素材同一顺序。
 */
export async function listSkippedItemsByCollection(
  collectionId: string,
): Promise<ExtractionItemRecord[]> {
  const rows = await getDb().extractionItem.findMany({
    where: { status: "skipped", extractionRun: { collectionId } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: ITEM_SELECT,
  });
  return (rows as RawItemRow[]).map(toItemRecord);
}

/** 素材库：组内按生成时间倒序（docs/prd/12 SHOULD）。 */
export async function listLibraryByCollection(collectionId: string): Promise<LibraryAssetRecord[]> {
  const rows = await getDb().libraryAsset.findMany({
    where: { collectionId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: LIBRARY_SELECT,
  });
  return rows;
}

export async function findLibraryAsset(assetId: string): Promise<LibraryAssetRecord | null> {
  const row = await getDb().libraryAsset.findUnique({ where: { id: assetId }, select: LIBRARY_SELECT });
  return row;
}

/** 删除一张素材；返回被删的 storage_key 与运行 id，供调用方清理磁盘。 */
export async function deleteLibraryAsset(
  assetId: string,
): Promise<{ storageKey: string; runId: string } | null> {
  const row = await getDb().libraryAsset.findUnique({
    where: { id: assetId },
    select: { storageKey: true, extractionRunId: true },
  });
  if (!row) return null;
  const { count } = await getDb().libraryAsset.deleteMany({ where: { id: assetId } });
  return count > 0 ? { storageKey: row.storageKey, runId: row.extractionRunId } : null;
}

/** 资源夹侧要的计数（「有运行中提取」判定与列表的派生状态）。 */
export interface ExtractionUsage {
  /** 排队或执行中的提取数：此时改图或删夹会影响正在进行的提取。 */
  activeRuns: number;
  runs: number;
  /** 素材库里的素材数。 */
  libraryAssets: number;
}

export async function countCollectionUsage(collectionId: string): Promise<ExtractionUsage> {
  const db = getDb();
  const [activeRuns, runs, libraryAssets] = await Promise.all([
    db.extractionRun.count({
      where: { collectionId, status: { in: ["queued", "running"] } },
    }),
    db.extractionRun.count({ where: { collectionId } }),
    db.libraryAsset.count({ where: { collectionId } }),
  ]);
  return { activeRuns, runs, libraryAssets };
}

/** 工作台「待创作」：还没有任何素材的资源夹数（docs/prd/09 MUST 1）。 */
export async function countCollectionsWithoutLibrary(): Promise<number> {
  return getDb().mediaCollection.count({ where: { libraryAssets: { none: {} } } });
}

export const extractionStore: ExtractionStore = {
  claimNextRun,
  updateRunProgress,
  updateRunFlatImage,
  finishRun,
  failRunningRuns,
  saveAssets,
  saveItems,
};
