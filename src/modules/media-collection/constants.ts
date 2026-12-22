/**
 * 媒体资源夹的常量：可接受的图片类型、状态枚举与界面文案（AGENTS.md 硬性规则 1：
 * 选项、枚举与文案集中在这里，不写死在组件或路由里）。
 */

/** MUST 3：只接受这三种图片类型，判断以文件内容为准。 */
export const ACCEPTED_IMAGE_MIME = ["image/jpeg", "image/png", "image/webp"] as const;

export type ImageMime = (typeof ACCEPTED_IMAGE_MIME)[number];

/** 落盘文件扩展名由内容判断结果决定，与用户上传时的文件名无关。 */
export const IMAGE_EXTENSION: Record<ImageMime, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** 原图存储子目录（assets/architecture.md「文件」）。 */
export const ASSET_STORAGE_PREFIX = "media-assets";

/**
 * 资源夹状态是派生值，不落库（docs/prd/01-media-collection.md「数据与接口」）。
 * 文案与发布下线后没有「已发布」状态（ADR 0012 第 3 条、MKACG-976）。
 */
export const COLLECTION_STATUSES = ["draft", "generating", "has_results"] as const;

export type CollectionStatus = (typeof COLLECTION_STATUSES)[number];

export const COLLECTION_STATUS_LABELS: Record<CollectionStatus, string> = {
  draft: "待处理",
  generating: "生成中",
  has_results: "有结果",
};

/** 列表分页默认与上限。 */
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 60;

/** 缩略图请求宽度：网格统一 `?w=400`（docs/prd/07-results.md SHOULD）。 */
export const DEFAULT_THUMBNAIL_WIDTH = 400;
export const MAX_THUMBNAIL_WIDTH = 1600;

export const COLLECTION_COPY = {
  createAction: "新建媒体资源夹",
  editAction: "编辑",
  saveAction: "保存",
  cancelAction: "取消",
  addImagesLabel: "添加图片",
  assetStateSaved: "已保存",
  assetStatePendingAdd: "待添加",
  assetStatePendingRemove: "待移除",
  undoRemove: "撤销移除",
  dropPending: "取消添加",
} as const;
