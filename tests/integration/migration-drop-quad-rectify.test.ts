import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

/**
 * 迁移用例（AC-MIGQ-1、AC-MIGQ-2）：删 `media_asset` 的 5 个四角框选列与 `library_asset.source`
 * 时，两表的行一条都不能少，其余列的内容一条都不能变。
 *
 * 做法与 `migration-drop-legacy-columns.test.ts` 一致：在独立 schema 里按名字顺序重放
 * 「本次迁移之前」的全部迁移 → 灌一份旧形状数据（带非空四角五列的照片、`source = 'rectified'`
 * 与 `source = 'model'` 两种素材）→ 只执行本次删列迁移 → 回读断言。
 *
 * 这条用例测的是 SQL 本身：迁移里若顺手写了 `DELETE FROM`、或者删错列，单测与类型检查都发现不了，
 * 只有回读行数、列清单与其余列取值能发现。
 */

const MIGRATION_DIR = path.resolve(import.meta.dirname, "../../prisma/migrations");

/** 被测迁移：删四角框选的 5 列与 `library_asset.source`（MKACG-1001 / ADR 0014 第 4 节）。 */
const TARGET_MIGRATION = "20261221000000_drop_quad_rectify";
const SCHEMA = "migration_drop_quad_rectify_check";

/** 迁移后 `media_asset` 应当只剩这 6 列，顺序即 `ordinal_position`。 */
const EXPECTED_MEDIA_COLUMNS = ["id", "storage_key", "file_name", "mime_type", "size", "created_at"];

/** 迁移后 `library_asset` 的列清单：除 `source` 之外原样保留，顺序即 `ordinal_position`。 */
const EXPECTED_LIBRARY_COLUMNS = [
  "id",
  "collection_id",
  "extraction_run_id",
  "source_asset_id",
  "category",
  "storage_key",
  "file_name",
  "mime_type",
  "width",
  "height",
  "sort_order",
  "created_at",
  "watermark_removed",
  "watermark_note",
];

/** 本次迁移要删掉的 5 个四角框选列。 */
const QUAD_COLUMNS = [
  "quad",
  "quad_kind",
  "quad_real_width",
  "quad_real_height",
  "rectified_key",
];

/**
 * 旧形状数据：`quad-photo` 是做过四角框选与矫正的照片，`plain-photo` 是没框选过的照片；
 * 素材里 `kept-rectified` 是矫正产物（`source = 'rectified'`），`kept-model` 是模型产物
 * （`source = 'model'`）。删列迁移必须一行都不碰它们。
 */
const LEGACY_SEED = `
INSERT INTO "media_collection" ("id", "name", "updated_at") VALUES
    ('drop-q-a', '删列用例-夹 A', '2026-12-01 00:00:00'),
    ('drop-q-b', '删列用例-夹 B', '2026-12-01 00:00:00');

INSERT INTO "media_asset"
    ("id", "storage_key", "file_name", "mime_type", "size", "created_at",
     "quad", "quad_kind", "quad_real_width", "quad_real_height", "rectified_key")
VALUES
    ('quad-photo', 'media-assets/quad-photo.png', 'quad-photo.png', 'image/png', 1024,
     '2026-12-01 01:00:00',
     '[[0.1,0.2],[0.9,0.2],[0.9,0.8],[0.1,0.8]]'::jsonb, 'surface', 900, 400,
     'media-assets/quad-photo-rectified.png'),
    ('plain-photo', 'media-assets/plain-photo.jpg', 'plain-photo.jpg', 'image/jpeg', 2048,
     '2026-12-01 02:00:00',
     NULL, NULL, NULL, NULL, NULL);

INSERT INTO "extraction_run"
    ("id", "collection_id", "status", "requirement", "categories", "source_asset_ids",
     "progress", "created_at", "finished_at")
VALUES
    ('drop-q-run', 'drop-q-a', 'succeeded', 'faithful', ARRAY['topdown']::TEXT[],
     ARRAY['quad-photo', 'plain-photo']::TEXT[], NULL, '2026-12-01 03:00:00',
     '2026-12-01 03:10:00');

INSERT INTO "library_asset"
    ("id", "collection_id", "extraction_run_id", "source_asset_id", "category", "storage_key",
     "file_name", "mime_type", "width", "height", "sort_order", "created_at",
     "watermark_removed", "watermark_note", "source")
VALUES
    ('kept-rectified', 'drop-q-a', 'drop-q-run', 'quad-photo', 'topdown',
     'library-assets/kept-rectified.png', 'kept-rectified.png', 'image/png', 900, 400, 0,
     '2026-12-01 03:05:00', true, '已裁掉底部水印', 'rectified'),
    ('kept-model', 'drop-q-b', 'drop-q-run', 'plain-photo', 'texture',
     'library-assets/kept-model.png', 'kept-model.png', 'image/png', 1024, 1024, 1,
     '2026-12-01 03:06:00', false, NULL, 'model');
`;

const TOTAL_MEDIA_ASSETS = 2;
const TOTAL_LIBRARY_ASSETS = 2;

function migrationFiles(): string[] {
  return readdirSync(MIGRATION_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

async function columnNames(table: string): Promise<string[]> {
  const { rows } = await client.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = $2
     ORDER BY ordinal_position`,
    [SCHEMA, table],
  );
  return rows.map((row) => row.column_name);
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
  await client.query(
    readFileSync(path.join(MIGRATION_DIR, TARGET_MIGRATION, "migration.sql"), "utf8"),
  );
  // 迁移文件里可能改过 search_path，回读前再明确一次。
  await client.query(`SET search_path TO "${SCHEMA}"`);
}, 60_000);

afterAll(async () => {
  await client.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await client.end();
});

describe("删四角框选列的迁移不改动任何一行（AC-MIGQ-2）", () => {
  test("AC-MIGQ-2 media_asset 行数与迁移前一致", async () => {
    const { rows } = await client.query<{ count: string }>(`SELECT count(*) AS count FROM "media_asset"`);
    expect(Number(rows[0].count)).toBe(TOTAL_MEDIA_ASSETS);
  });

  test("AC-MIGQ-2 media_asset 恰好剩 6 列", async () => {
    expect(await columnNames("media_asset")).toEqual(EXPECTED_MEDIA_COLUMNS);
  });

  test("AC-MIGQ-2 media_asset 的 5 个四角框选列都不存在", async () => {
    const { rows } = await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = 'media_asset' AND column_name = ANY($2::TEXT[])`,
      [SCHEMA, QUAD_COLUMNS],
    );
    expect(rows.map((row) => row.column_name)).toEqual([]);
  });

  test("AC-MIGQ-2 media_asset 其余列的值与迁移前一致", async () => {
    const { rows } = await client.query(
      `SELECT "id", "storage_key", "file_name", "mime_type", "size",
              to_char("created_at", 'YYYY-MM-DD HH24:MI:SS') AS "created_at"
       FROM "media_asset" ORDER BY "id"`,
    );
    expect(rows).toEqual([
      {
        id: "plain-photo",
        storage_key: "media-assets/plain-photo.jpg",
        file_name: "plain-photo.jpg",
        mime_type: "image/jpeg",
        size: 2048,
        created_at: "2026-12-01 02:00:00",
      },
      {
        id: "quad-photo",
        storage_key: "media-assets/quad-photo.png",
        file_name: "quad-photo.png",
        mime_type: "image/png",
        size: 1024,
        created_at: "2026-12-01 01:00:00",
      },
    ]);
  });

  test("AC-MIGQ-2 library_asset 行数不变，且不再有 source 列", async () => {
    const { rows } = await client.query<{ count: string }>(`SELECT count(*) AS count FROM "library_asset"`);
    expect(Number(rows[0].count)).toBe(TOTAL_LIBRARY_ASSETS);

    expect(await columnNames("library_asset")).toEqual(EXPECTED_LIBRARY_COLUMNS);
  });

  test("AC-MIGQ-2 library_asset 其余列的值与迁移前一致", async () => {
    const { rows } = await client.query(
      `SELECT "id", "collection_id", "extraction_run_id", "source_asset_id", "category",
              "storage_key", "file_name", "mime_type", "width", "height", "sort_order",
              "watermark_removed", "watermark_note",
              to_char("created_at", 'YYYY-MM-DD HH24:MI:SS') AS "created_at"
       FROM "library_asset" ORDER BY "id"`,
    );
    expect(rows).toEqual([
      {
        id: "kept-model",
        collection_id: "drop-q-b",
        extraction_run_id: "drop-q-run",
        source_asset_id: "plain-photo",
        category: "texture",
        storage_key: "library-assets/kept-model.png",
        file_name: "kept-model.png",
        mime_type: "image/png",
        width: 1024,
        height: 1024,
        sort_order: 1,
        watermark_removed: false,
        watermark_note: null,
        created_at: "2026-12-01 03:06:00",
      },
      {
        id: "kept-rectified",
        collection_id: "drop-q-a",
        extraction_run_id: "drop-q-run",
        source_asset_id: "quad-photo",
        category: "topdown",
        storage_key: "library-assets/kept-rectified.png",
        file_name: "kept-rectified.png",
        mime_type: "image/png",
        width: 900,
        height: 400,
        sort_order: 0,
        watermark_removed: true,
        watermark_note: "已裁掉底部水印",
        created_at: "2026-12-01 03:05:00",
      },
    ]);
  });
});
