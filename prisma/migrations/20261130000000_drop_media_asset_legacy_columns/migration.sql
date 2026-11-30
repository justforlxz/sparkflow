-- 删除 `media_asset` 上的两个回滚兼容列：`collection_id` 与 `sort_order`
-- （MKACG-981、ADR 0012 第 1 条、AGENTS.md 硬性规则 3「删列/改名拆两个版本」的第二版）。
--
-- 上一版 `20261124120000_collection_asset_pool`（MKACG-973）只建 `collection_asset` 并搬数据，
-- 把这两列留成兼容列，让回滚到旧镜像时仍读得出照片。目标环境已按「换镜像重启」部署过那一版
-- （docs/development.md「部署」），仓库里也没有代码再读写它们，所以本版把它们连同索引与外键删掉。
--
-- 只删列，不动行：
-- - **MUST NOT 删除任何 `media_asset` 行**（AC-DROP-1）；
-- - **MUST NOT 改动 `collection_asset`**（AC-DROP-2）；
-- - **MUST NOT 动四角框选的 5 列** `quad` / `quad_kind` / `quad_real_width` / `quad_real_height` /
--   `rectified_key`（MKACG-1001、docs/prd/13-quad-rectify.md）。
--
-- 迁移前先 `pg_dump` 备份（阶段 44 硬判据），备份路径见 `docs/acceptance/records.md` 的记录行。

-- DropForeignKey
ALTER TABLE "media_asset" DROP CONSTRAINT "media_asset_collection_id_fkey";

-- DropIndex
DROP INDEX "media_asset_collection_id_sort_order_idx";

-- AlterTable
ALTER TABLE "media_asset" DROP COLUMN "collection_id",
DROP COLUMN "sort_order";
