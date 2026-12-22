import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

/**
 * 迁移用例（ADR 0014 第 2 节）：`20261222120000_two_stage_extraction_model` 在**老库**上执行后，
 * 运行与素材行一条不丢，条目按「运行 × 类别」去重后唯一索引建得起来。
 *
 * 做法：在独立 schema 里按名字顺序重放「本次迁移之前」的全部旧迁移 → 灌一份旧模型数据
 * （运行带 `requirement` / `current_item_key`，条目带 `source_asset_id` 且有同运行同类别的重复行）
 * → 只执行本次迁移 → 回读断言。独立 schema 是为了不碰其它集成用例在 public 里的数据。
 */

const MIGRATION_DIR = path.resolve(import.meta.dirname, "../../prisma/migrations");

/** 被测迁移：删旧列、加新列、条目按「运行 × 类别」去重并建唯一索引。 */
const TARGET_MIGRATION = "20261222120000_two_stage_extraction_model";
const SCHEMA = "migration_two_stage_extraction";

const COLLECTION_ID = "mig-t-collection";
const RUN_ID = "mig-t-run";

/** 旧模型数据：同一次运行同一类别有两条条目（用来验证去重），另有一类只有一条。 */
const LEGACY_SEED = `
INSERT INTO "media_collection" ("id", "name", "updated_at") VALUES
    ('${COLLECTION_ID}', '迁移用例-两段式提取', now());

INSERT INTO "extraction_run"
    ("id", "collection_id", "status", "requirement", "categories", "source_asset_ids",
     "progress", "extra_prompt", "current_item_key", "created_at")
VALUES
    ('${RUN_ID}', '${COLLECTION_ID}', 'partial', 'faithful',
     ARRAY['topdown', 'texture']::TEXT[], ARRAY['mig-t-img-1', 'mig-t-img-2']::TEXT[],
     '{"done": 1, "total": 4}'::jsonb, '只保留干净背景', 'mig-t-img-2|texture', now());

INSERT INTO "extraction_item"
    ("id", "extraction_run_id", "source_asset_id", "category", "status", "created_at")
VALUES
    ('mig-t-item-topdown-old', '${RUN_ID}', 'mig-t-img-1', 'topdown', 'failed',
     '2026-12-01T00:00:00Z'),
    ('mig-t-item-topdown-new', '${RUN_ID}', 'mig-t-img-2', 'topdown', 'succeeded',
     '2026-12-02T00:00:00Z'),
    ('mig-t-item-texture', '${RUN_ID}', 'mig-t-img-1', 'texture', 'skipped',
     '2026-12-01T00:00:00Z');

INSERT INTO "library_asset"
    ("id", "collection_id", "extraction_run_id", "source_asset_id", "category",
     "storage_key", "file_name", "mime_type", "sort_order")
VALUES
    ('mig-t-asset-1', '${COLLECTION_ID}', '${RUN_ID}', 'mig-t-img-1', 'topdown',
     'library-assets/a.png', 'a.png', 'image/png', 1),
    ('mig-t-asset-2', '${COLLECTION_ID}', '${RUN_ID}', 'mig-t-img-2', 'texture',
     'library-assets/b.png', 'b.png', 'image/png', 2);
`;

const client = new Client({ connectionString: process.env.DATABASE_URL });

beforeAll(async () => {
  await client.connect();
  await client.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await client.query(`CREATE SCHEMA "${SCHEMA}"`);
  await client.query(`SET search_path TO "${SCHEMA}"`);

  const files = readdirSync(MIGRATION_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const target = files.indexOf(TARGET_MIGRATION);
  expect(target).toBeGreaterThan(0);

  for (const name of files.slice(0, target)) {
    await client.query(readFileSync(path.join(MIGRATION_DIR, name, "migration.sql"), "utf8"));
  }
  await client.query(LEGACY_SEED);
  await client.query(
    readFileSync(path.join(MIGRATION_DIR, TARGET_MIGRATION, "migration.sql"), "utf8"),
  );
}, 120_000);

afterAll(async () => {
  await client.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await client.end();
});

async function columnsOf(table: string): Promise<string[]> {
  const { rows } = await client.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = $2
     ORDER BY column_name`,
    [SCHEMA, table],
  );
  return rows.map((row) => row.column_name);
}

describe("迁移 20261222120000：列变化与行保留", () => {
  test("extraction_run 加 flat_image_key / current_category，删 requirement / current_item_key", async () => {
    const columns = await columnsOf("extraction_run");

    expect(columns).toContain("flat_image_key");
    expect(columns).toContain("current_category");
    expect(columns).not.toContain("requirement");
    expect(columns).not.toContain("current_item_key");
  });

  test("extraction_item 删 source_asset_id，加 seam_score / seam_pass", async () => {
    const columns = await columnsOf("extraction_item");

    expect(columns).not.toContain("source_asset_id");
    expect(columns).toContain("seam_score");
    expect(columns).toContain("seam_pass");
  });

  test("library_asset 删 source_asset_id，加 seam_score / seam_pass", async () => {
    const columns = await columnsOf("library_asset");

    expect(columns).not.toContain("source_asset_id");
    expect(columns).toContain("seam_score");
    expect(columns).toContain("seam_pass");
  });

  test("SHOULD 不丢行：运行与素材行一条不少，其余列的内容原样保留", async () => {
    const run = await client.query<{
      status: string;
      categories: string[];
      source_asset_ids: string[];
      progress: unknown;
      extra_prompt: string | null;
      flat_image_key: string | null;
      current_category: string | null;
    }>(
      `SELECT "status", "categories", "source_asset_ids", "progress", "extra_prompt",
              "flat_image_key", "current_category"
       FROM "extraction_run" WHERE "id" = $1`,
      [RUN_ID],
    );
    expect(run.rows[0]).toMatchObject({
      status: "partial",
      categories: ["topdown", "texture"],
      source_asset_ids: ["mig-t-img-1", "mig-t-img-2"],
      progress: { done: 1, total: 4 },
      extra_prompt: "只保留干净背景",
      // 新列在旧行上是 NULL：没有融合产物，也没有在跑的类别。
      flat_image_key: null,
      current_category: null,
    });

    const assets = await client.query<{ id: string; category: string }>(
      `SELECT "id", "category" FROM "library_asset" WHERE "collection_id" = $1 ORDER BY "sort_order"`,
      [COLLECTION_ID],
    );
    expect(assets.rows.map((row) => row.id)).toEqual(["mig-t-asset-1", "mig-t-asset-2"]);
    expect(assets.rows.map((row) => row.category)).toEqual(["topdown", "texture"]);
  });
});

describe("迁移 20261222120000：条目按「运行 × 类别」去重后建唯一索引", () => {
  test("同一（运行 × 类别）只留创建时间最新的一条", async () => {
    const { rows } = await client.query<{ id: string; category: string; status: string }>(
      `SELECT "id", "category", "status" FROM "extraction_item"
       WHERE "extraction_run_id" = $1 ORDER BY "category"`,
      [RUN_ID],
    );

    // 两条 topdown 里留下的是较新的那条；texture 只有一条，原样保留。
    expect(rows).toEqual([
      { id: "mig-t-item-texture", category: "texture", status: "skipped" },
      { id: "mig-t-item-topdown-new", category: "topdown", status: "succeeded" },
    ]);
  });

  test("唯一索引 extraction_item_extraction_run_id_category_key 存在且生效", async () => {
    const index = await client.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes
       WHERE schemaname = $1 AND tablename = 'extraction_item'
         AND indexname = 'extraction_item_extraction_run_id_category_key'`,
      [SCHEMA],
    );
    expect(index.rows[0]?.indexdef).toContain("UNIQUE");

    // 再插一条同一（运行 × 类别）会被唯一索引拒绝。
    await expect(
      client.query(
        `INSERT INTO "extraction_item"
           ("id", "extraction_run_id", "category", "status") VALUES ($1, $2, 'topdown', 'failed')`,
        ["mig-t-item-duplicate", RUN_ID],
      ),
    ).rejects.toThrow(/duplicate key|唯一/i);
  });
});
