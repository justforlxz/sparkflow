-- 删除四角框选与单应矫正的整条链路（ADR 0014 第 4 节「明确删除的东西」）。
--
-- 这一段服务于「把一张单图矫正成俯视图」，已被「多张照片融合成一张平面图」取代；
-- 两套并存会让用户不知道该用哪个，所以代码、接口、界面与本迁移一起删干净，不留兼容层。
--
-- 1. `media_asset` 上的 5 列：
--    - `quad`：用户框选的四个角（归一化 `[[x,y]×4]`）；
--    - `quad_kind`：框选用途 `surface` / `pattern`；
--    - `quad_real_width` / `quad_real_height`：用户手输的实际尺寸（毫米）；
--    - `rectified_key`：矫正图的 storage_key。
-- 2. `library_asset.source`：取值去掉 `rectified` 之后只剩 `model` 一个值，列不再有信息量。
--
-- 只删列，不动行：`media_asset` 与 `library_asset` 的行数、其余列的内容必须一条不变。
-- 迁移前先 `pg_dump` 备份。

-- AlterTable
ALTER TABLE "library_asset" DROP COLUMN "source";

-- AlterTable
ALTER TABLE "media_asset" DROP COLUMN "quad",
DROP COLUMN "quad_kind",
DROP COLUMN "quad_real_height",
DROP COLUMN "quad_real_width",
DROP COLUMN "rectified_key";
