import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

/**
 * 迁移用例（AC-DROP-1、AC-DROP-2）：删 `media_asset` 的两个回滚兼容列时，一行数据都不能少。
 *
 * 做法与 `migration-pool.test.ts` 一致：在独立 schema 里按名字顺序重放「本次迁移之前」的全部迁移
 * （含照片池化与四角框选）→ 灌一份旧形状数据（既有 `collection_id` 非空的迁移遗留照片，也有池化后
 * 的无归属照片）→ 只执行本次删列迁移 → 回读断言。
 *
 * 这条用例测的是 SQL 本身：迁移里若顺手写了 `DELETE FROM "media_asset"`、或者用 `ALTER TABLE ...
 * DROP COLUMN ... CASCADE` 连带删掉别的列，单测与类型检查都发现不了，只有回读行数与列清单能发现。
 */

const MIGRATION_DIR = path.resolve(import.meta.dirname, "../../prisma/migrations");

/** 被测迁移：删除 `media_asset.collection_id` 与 `sort_order`（MKACG-981）。 */
const TARGET_MIGRATION = "20261130000000_drop_media_asset_legacy_columns";
const SCHEMA = "migration_drop_legacy_columns_check";

/** 迁移后 `media_asset` 应当只剩这 11 列，顺序即 `ordinal_position`。 */
const EXPECTED_COLUMNS = [
  "id",
  "storage_key",
  "file_name",
  "mime_type",
  "size",
  "created_at",
  "quad",
  "quad_kind",
  "quad_real_width",
  "quad_real_height",
  "rectified_key",
];

/**
 * 旧形状数据：`pooled` 与 `pooled-2` 是池化后没有归属的照片（`collection_id` 为 NULL），
 * `legacy-1` / `legacy-2` 是迁移遗留、带着旧归属的照片。
 */
const LEGACY_SEED = `
INSERT INTO "media_collection" ("id", "name", "updated_at") VALUES
    ('drop-a', '删列用例-夹 A', now()),
    ('drop-b', '删列用例-夹 B', now());

INSERT INTO "media_asset"
    ("id", "collection_id", "sort_order", "storage_key", "file_name", "mime_type", "size", "created_at",
     "quad", "quad_kind", "quad_real_width", "quad_real_height", "rectified_key")
VALUES
    ('legacy-1', 'drop-a', 2, 'media-assets/legacy-1.png', 'legacy-1.png', 'image/png', 1, now(),
     '[[0.1,0.1],[0.9,0.1],[0.9,0.9],[0.1,0.9]]'::jsonb, 'surface', 900, 400, 'media-assets/legacy-1-rectified.png'),
    ('legacy-2', 'drop-a', 0, 'media-assets/legacy-2.png', 'legacy-2.png', 'image/png', 2, now(),
     NULL, NULL, NULL, NULL, NULL),
    ('pooled', NULL, 0, 'media-assets/pooled.png', 'pooled.png', 'image/png', 3, now(),
     NULL, NULL, NULL, NULL, NULL),
    ('pooled-2', NULL, 0, 'media-assets/pooled-2.png', 'pooled-2.png', 'image/jpeg', 4, now(),
     NULL, NULL, NULL, NULL, NULL);

-- 关联行：'pooled' 同时属于两个夹；'legacy-2' 不在任何夹里。删列迁移必须一行都不碰它们。
INSERT INTO "collection_asset" ("collection_id", "asset_id", "sort_order", "added_at") VALUES
    ('drop-a', 'legacy-1', 0, now()),
    ('drop-a', 'legacy-2', 1, now()),
    ('drop-a', 'pooled', 2, now()),
    ('drop-b', 'pooled', 0, now());
`;

const TOTAL_ASSETS = 4;
const TOTAL_LINKS = 4;

function migrationFiles(): string[] {
  return readdirSync(MIGRATION_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

const client = new Client({ connectionString: process.env.DATABASE_URL });

beforeAll(async () => {
  await client.connect();
  await client.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await client.query(`CREATE SCHEMA "${SCHEMA}"`);
  await client.query(`SET search_path TO "${SCHEMA}"`);

  const files = migrationFiles();
  const target = files.indexOf(TARGET_MIGRATION);
  expect(target).toBeGreaterThan(0);

  for (const name of files.slice(0, target)) {
    await client.query(readFileSync(path.join(MIGRATION_DIR, name, "migration.sql"), "utf8"));
  }
  await client.query(LEGACY_SEED);
  await client.query(readFileSync(path.join(MIGRATION_DIR, TARGET_MIGRATION, "migration.sql"), "utf8"));
  await client.query(`SET search_path TO "${SCHEMA}"`);
}, 60_000);

afterAll(async () => {
  await client.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await client.end();
});

describe("删列迁移后的数据与表结构不变量（AC-DROP-1、AC-DROP-2）", () => {
  test("AC-DROP-1 media_asset 行数与迁移前一致", async () => {
    const { rows } = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM "media_asset"`,
    );
    expect(Number(rows[0].count)).toBe(TOTAL_ASSETS);
  });

  test("AC-DROP-1 media_asset 恰好剩 11 列，旧列与四角框选列都在期望位置上", async () => {
    const { rows } = await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = 'media_asset'
       ORDER BY ordinal_position`,
      [SCHEMA],
    );
    expect(rows.map((row) => row.column_name)).toEqual(EXPECTED_COLUMNS);
  });

  test("AC-DROP-1 旧索引与旧外键都已删除，没有别的东西依赖它们", async () => {
    const indexes = await client.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = $1 AND tablename = 'media_asset'
       ORDER BY indexname`,
      [SCHEMA],
    );
    expect(indexes.rows.map((row) => row.indexname)).toEqual(["media_asset_pkey"]);

    const constraints = await client.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE conrelid = $1::regclass
       ORDER BY conname`,
      [`"${SCHEMA}"."media_asset"`],
    );
    expect(constraints.rows.map((row) => row.conname)).toEqual(["media_asset_pkey"]);
  });

  test("AC-DROP-1 四角框选与矫正的 5 列内容原样保留", async () => {
    const { rows } = await client.query<{
      quad: unknown;
      quad_kind: string | null;
      quad_real_width: number | null;
      quad_real_height: number | null;
      rectified_key: string | null;
    }>(
      `SELECT quad, quad_kind, quad_real_width, quad_real_height, rectified_key
       FROM "media_asset" WHERE "id" = 'legacy-1'`,
    );
    expect(rows).toEqual([
      {
        quad: [
          [0.1, 0.1],
          [0.9, 0.1],
          [0.9, 0.9],
          [0.1, 0.9],
        ],
        quad_kind: "surface",
        quad_real_width: 900,
        quad_real_height: 400,
        rectified_key: "media-assets/legacy-1-rectified.png",
      },
    ]);
  });

  test("AC-DROP-2 collection_asset 行数与内容都与迁移前一致", async () => {
    const { rows } = await client.query<{ collection_id: string; asset_id: string; sort_order: number }>(
      `SELECT collection_id, asset_id, sort_order FROM "collection_asset"
       ORDER BY collection_id, asset_id`,
    );
    expect(rows).toEqual([
      { collection_id: "drop-a", asset_id: "legacy-1", sort_order: 0 },
      { collection_id: "drop-a", asset_id: "legacy-2", sort_order: 1 },
      { collection_id: "drop-a", asset_id: "pooled", sort_order: 2 },
      { collection_id: "drop-b", asset_id: "pooled", sort_order: 0 },
    ]);
    expect(rows).toHaveLength(TOTAL_LINKS);
  });
});
