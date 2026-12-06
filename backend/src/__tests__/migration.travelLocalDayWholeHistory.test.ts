import fs from "fs";
import path from "path";

import { prisma } from "../db";

/**
 * Migration 20261206120000 (ADR 0004, owner 2026-12-06) moves every account's cutover to the
 * start of history and drops the per-trip re-cut spans, leaving one `pending` re-cut row per
 * account that had a legacy part. Replayed against a SCRATCH schema holding the shape
 * `20261205120000_travel_local_day` left, with rows in the OLD shape (a cutover in the
 * future, one already at the epoch, a re-cut span, an account without a cutover).
 */

const MIGRATION = path.join(
  __dirname,
  "../../prisma/migrations/20261206120000_travel_local_day_whole_history/migration.sql"
);
const SCHEMA = "migtest_whole_history";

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
  `CREATE TABLE country_days (
     id TEXT PRIMARY KEY, user_id TEXT NOT NULL, date TIMESTAMP(3) NOT NULL,
     country_code TEXT NOT NULL, source TEXT NOT NULL, day_rule TEXT NOT NULL DEFAULT 'utc', point_count INTEGER NOT NULL)`,
  `CREATE TABLE day_rule_spans (
     id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, from_at TIMESTAMP(3) NOT NULL,
     until_at TIMESTAMP(3), trip_id TEXT)`,
  `INSERT INTO users (id) VALUES ('berlin'), ('tokyo'), ('fresh'), ('epoch')`,
  `INSERT INTO day_rule_spans (id, user_id, kind, from_at, until_at, trip_id) VALUES
     ('s1', 'berlin', 'cutover', '2026-12-05 23:00:00', NULL, NULL),
     ('s2', 'tokyo', 'cutover', '2026-12-05 15:00:00', NULL, NULL),
     ('s3', 'tokyo', 'recut', '2026-11-01 00:00:00', '2026-11-10 00:00:00', 'trip-1'),
     ('s4', 'epoch', 'cutover', '1970-01-01 00:00:00', NULL, NULL)`,
  `INSERT INTO country_days (id, user_id, date, country_code, source, day_rule, point_count) VALUES
     ('c1', 'berlin', '2026-11-20', 'DE', 'travtrack', 'utc', 40),
     ('c2', 'berlin', '2026-11-20', 'DE', 'dawarich', 'utc', 7)`,
];

type Row = Record<string, unknown>;

describe("migration 20261206120000 — the whole history is travel-local", () => {
  let after: {
    spans: Row[];
    recuts: Row[];
    countryDays: Row[];
    secondRunRecutRows: number;
  };

  beforeAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await prisma.$executeRawUnsafe(`CREATE SCHEMA ${SCHEMA}`);
    after = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO ${SCHEMA}, public`);
      for (const sql of PRE_MIGRATION) await tx.$executeRawUnsafe(sql);
      const all = statements();
      for (const sql of all) await tx.$executeRawUnsafe(sql);
      const read = (sql: string) => tx.$queryRawUnsafe<Row[]>(sql);
      const spans = await read(
        `SELECT user_id, kind, from_at FROM day_rule_spans ORDER BY user_id, kind`
      );
      const recuts = await read(
        `SELECT user_id, status, before, days_changed FROM travel_day_recuts ORDER BY user_id`
      );
      const countryDays = await read(
        `SELECT id, source, day_rule, point_count FROM country_days ORDER BY id`
      );
      // Replayed: an account already at the epoch owes nothing, a `done` row is left alone.
      await tx.$executeRawUnsafe(`UPDATE travel_day_recuts SET status = 'done', days_changed = 3`);
      let secondRunRecutRows = 0;
      for (const sql of all.filter((s) => /^(INSERT|UPDATE|DELETE)/.test(s))) {
        secondRunRecutRows += Number(await tx.$executeRawUnsafe(sql));
      }
      const doneKept = await read(
        `SELECT count(*)::int AS n FROM travel_day_recuts WHERE status = 'done' AND days_changed = 3`
      );
      expect(doneKept[0].n).toBe(2);
      return { spans, recuts, countryDays, secondRunRecutRows };
    });
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  });

  it("moves every cutover to the start of history, the epoch the home span uses", () => {
    const cutovers = after.spans.filter((s) => s.kind === "cutover");
    expect(cutovers.map((s) => [s.user_id, (s.from_at as Date).toISOString()])).toEqual([
      ["berlin", "1970-01-01T00:00:00.000Z"],
      ["epoch", "1970-01-01T00:00:00.000Z"],
      ["tokyo", "1970-01-01T00:00:00.000Z"],
    ]);
  });

  it("deletes the per-trip re-cut spans, which are redundant now", () => {
    expect(after.spans.filter((s) => s.kind === "recut")).toEqual([]);
  });

  it("owes a re-cut to the accounts that had a legacy part, and to no one else", () => {
    expect(after.recuts.map((r) => [r.user_id, r.status, r.before, r.days_changed])).toEqual([
      ["berlin", "pending", null, null],
      ["tokyo", "pending", null, null],
    ]);
  });

  it("rewrites no country day: the projections re-derive them afterwards", () => {
    expect(after.countryDays).toEqual([
      { id: "c1", source: "travtrack", day_rule: "utc", point_count: 40 },
      { id: "c2", source: "dawarich", day_rule: "utc", point_count: 7 },
    ]);
  });

  it("is idempotent: a second run inserts and changes nothing", () => {
    expect(after.secondRunRecutRows).toBe(0);
  });
});
