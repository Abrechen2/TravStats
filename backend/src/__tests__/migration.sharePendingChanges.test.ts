import fs from "fs";
import path from "path";

import { prisma } from "../db";

/**
 * Migration 20261128181735 adds the held-change items (owner, 2026-11-28) and moves the old
 * per-entry notices out of the way: their changes are in the data already, so an unread
 * `created`/`updated`/`deleted` entry notice becomes read history (the badge counts the grouped
 * items instead), while an open conflict, a trip notice and a delete's action stay as they were.
 * Replayed against a scratch schema holding the old shape with rows in it.
 */

const MIGRATION = path.join(
  __dirname,
  "../../prisma/migrations/20261128181735_share_pending_changes/migration.sql"
);
const SCHEMA = "migtest_share_pending";

function statements(): string[] {
  return fs
    .readFileSync(MIGRATION, "utf-8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const PRE_MIGRATION = [
  `CREATE TABLE users (id TEXT PRIMARY KEY)`,
  `CREATE TABLE trip_share_groups (id TEXT PRIMARY KEY)`,
  `CREATE TABLE user_settings (id TEXT PRIMARY KEY, user_id TEXT NOT NULL)`,
  `CREATE TABLE share_notices (
     id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, entity_type TEXT,
     read_at TIMESTAMP(3), undone_at TIMESTAMP(3))`,
  `INSERT INTO users (id) VALUES ('u1')`,
  `INSERT INTO user_settings (id, user_id) VALUES ('s1', 'u1')`,
  `INSERT INTO share_notices (id, user_id, kind, entity_type, read_at) VALUES
     ('updated-unread', 'u1', 'updated', 'flight', NULL),
     ('created-unread', 'u1', 'created', 'cruise', NULL),
     ('deleted-unread', 'u1', 'deleted', 'flight', NULL),
     ('conflict-unread', 'u1', 'conflict', 'flight', NULL),
     ('trip-unread', 'u1', 'updated', 'trip', NULL),
     ('shared-unread', 'u1', 'shared', NULL, NULL),
     ('updated-read', 'u1', 'updated', 'flight', '2026-01-01T00:00:00Z')`,
];

type Row = { id: string; read_at: Date | null; undone_at: Date | null };

describe("migration 20261128181735 — held changes for linked trips", () => {
  let notices: Row[];
  let settingsMode: unknown;

  beforeAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await prisma.$executeRawUnsafe(`CREATE SCHEMA ${SCHEMA}`);
    [notices, settingsMode] = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO ${SCHEMA}`);
      for (const sql of PRE_MIGRATION) await tx.$executeRawUnsafe(sql);
      for (const sql of statements()) await tx.$executeRawUnsafe(sql);
      const rows = await tx.$queryRawUnsafe<Row[]>(
        `SELECT id, read_at, undone_at FROM share_notices ORDER BY id`
      );
      const [s] = await tx.$queryRawUnsafe<{ share_changes_mode: unknown }[]>(
        `SELECT share_changes_mode FROM user_settings`
      );
      return [rows, s.share_changes_mode] as const;
    });
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await prisma.$disconnect();
  });

  const byId = (id: string) => notices.find((n) => n.id === id)!;

  it("migration of old notices: unread entry notices become read history", () => {
    expect(byId("updated-unread").read_at).not.toBeNull();
    expect(byId("created-unread").read_at).not.toBeNull();
    expect(byId("deleted-unread").read_at).not.toBeNull();
    // The delete keeps its action: its copy was not removed.
    expect(byId("deleted-unread").undone_at).toBeNull();
    expect(byId("updated-read").read_at).toEqual(new Date("2026-01-01T00:00:00Z"));
  });

  it("leaves an open conflict, a trip notice and a share notice unread", () => {
    expect(byId("conflict-unread").read_at).toBeNull();
    expect(byId("trip-unread").read_at).toBeNull();
    expect(byId("shared-unread").read_at).toBeNull();
  });

  it("gives every existing account the instance default (no stored mode)", () => {
    expect(settingsMode).toBeNull();
  });
});
