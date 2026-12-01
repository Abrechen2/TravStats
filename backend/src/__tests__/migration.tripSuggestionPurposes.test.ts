import fs from "fs";
import path from "path";

import { prisma } from "../db";

/**
 * Migration 20261201185649 adds `user_settings.trip_suggestion_purposes`
 * (spec 2026-12-01-trip-suggestions-by-purpose). NULL reads as both purposes
 * off, so the migration must write every EXISTING account explicitly from its
 * master switch — and give an account without a settings row one — or the
 * upgrade would silently take every card away. Replayed against a scratch
 * schema holding rows in the old shape.
 */
const MIGRATION = path.join(
  __dirname,
  "../../prisma/migrations/20261201185649_trip_suggestion_purposes/migration.sql"
);
const SCHEMA = "migtest_trip_suggestion_purposes";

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

type Row = { user_id: string; purposes: unknown };

describe("migration 20261201185649 — trip suggestion purposes from the master", () => {
  let rows: Record<string, unknown>;

  beforeAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await prisma.$executeRawUnsafe(`CREATE SCHEMA ${SCHEMA}`);
    rows = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO ${SCHEMA}, public`);
      await tx.$executeRawUnsafe(`CREATE TABLE users (id TEXT PRIMARY KEY)`);
      await tx.$executeRawUnsafe(
        `CREATE TABLE user_settings (id TEXT PRIMARY KEY, user_id TEXT UNIQUE NOT NULL,
           data JSONB NOT NULL, updated_at TIMESTAMP NOT NULL,
           trip_suggestions_enabled BOOLEAN NOT NULL DEFAULT true)`
      );
      await tx.$executeRawUnsafe(`INSERT INTO users (id) VALUES ('on'), ('off'), ('norow')`);
      await tx.$executeRawUnsafe(
        `INSERT INTO user_settings (id, user_id, data, updated_at, trip_suggestions_enabled)
         VALUES ('s1', 'on', '{}', now(), true), ('s2', 'off', '{}', now(), false)`
      );
      for (const sql of statements()) await tx.$executeRawUnsafe(sql);
      const out = await tx.$queryRawUnsafe<Row[]>(
        `SELECT user_id, trip_suggestion_purposes AS purposes FROM user_settings`
      );
      return Object.fromEntries(out.map((r) => [r.user_id, r.purposes]));
    });
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await prisma.$disconnect();
  });

  it("migration keeps the cards of an account with master on", () => {
    expect(rows.on).toEqual({
      business: { enabled: true, requireEvidence: false },
      private: { enabled: true },
    });
  });

  it("writes an account with master off as both purposes off", () => {
    expect(rows.off).toEqual({
      business: { enabled: false, requireEvidence: false },
      private: { enabled: false },
    });
  });

  it("gives an account without a settings row one with both purposes on", () => {
    expect(rows.norow).toEqual({
      business: { enabled: true, requireEvidence: false },
      private: { enabled: true },
    });
  });
});
