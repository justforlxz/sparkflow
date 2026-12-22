-- 提取改两段式：数据模型与类别收敛（ADR 0014 第 2 节「数据模型」、第 4 节「明确删除的东西」）。
--
-- 1. `extraction_run`：
--    - 新增 `flat_image_key`：融合产出的平面图的 storage_key；
--    - 新增 `current_category`：正在处理的类别（取代按原图分格的 `current_item_key`）；
--    - 删除 `requirement`（faithful / flatten / dereflect）：新流程没有这个选择项；
--    - 删除 `current_item_key`：新流程是串行两段，不是并行的格子。
-- 2. `extraction_item`：
--    - 键从「原图 × 类别」改为「运行 × 类别」，`source_asset_id` 不再是键的一部分，整列删除
--      （原图清单在 `extraction_run.source_asset_ids` 上）；
--    - 新增 `seam_score` / `seam_pass`：四方连续判定结果；
--    - 新增唯一索引 `(extraction_run_id, category)`。
-- 3. `library_asset`：
--    - 删除 `source_asset_id`：来源改为「这次运行」（`extraction_run_id` 已存在）；
--    - 新增 `seam_score` / `seam_pass`。
--
-- 只删列与去重，不删运行与素材行：`extraction_run` / `library_asset` 的行数、其余列的内容
-- 必须一条不变。旧模型下一次运行有「原图数 × 类别数」条 `extraction_item`，新模型的唯一索引
-- 要求同一次运行同一类别只有一条 —— 按创建时间保留最新一条，其余删除（它们指向的素材早已被
-- 重跑顶掉，只有条目这一行是历史残留）。旧行的 `category` 取值原样保留：界面认不出的 key
-- 原样显示，不把历史数据改写成新类别。
--
-- 迁移前先 `pg_dump` 备份。

-- 去重：同一（运行 × 类别）只留最新一条，唯一索引才建得起来。
DELETE FROM "extraction_item" AS stale
USING "extraction_item" AS newest
WHERE stale."extraction_run_id" = newest."extraction_run_id"
  AND stale."category" = newest."category"
  AND (stale."created_at", stale."id") < (newest."created_at", newest."id");

-- AlterTable
ALTER TABLE "extraction_item" DROP COLUMN "source_asset_id",
ADD COLUMN     "seam_pass" BOOLEAN,
ADD COLUMN     "seam_score" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "extraction_run" DROP COLUMN "current_item_key",
DROP COLUMN "requirement",
ADD COLUMN     "current_category" TEXT,
ADD COLUMN     "flat_image_key" TEXT;

-- AlterTable
ALTER TABLE "library_asset" DROP COLUMN "source_asset_id",
ADD COLUMN     "seam_pass" BOOLEAN,
ADD COLUMN     "seam_score" DOUBLE PRECISION;

-- CreateIndex
CREATE UNIQUE INDEX "extraction_item_extraction_run_id_category_key" ON "extraction_item"("extraction_run_id", "category");
