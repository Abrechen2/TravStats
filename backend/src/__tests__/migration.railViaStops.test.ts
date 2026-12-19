import fs from "fs";
import path from "path";

import { prisma } from "../db";

/**
 * Migration 20261218161017 adds the nullable `rail_journeys.via_stops` column
 * (forgejo#449). Its promise: additive and lossless — every ride logged before
 * it keeps its row and its line, and reads "no via-stops" (NULL). Replayed
 * against a scratch schema holding the old shape with rows in it, as in
 * `migration.railTransitMode.test.ts`.
 */

const MIGRATION = path.join(
  __dirname,
  "../../prisma/migrations/20261218161017_rail_via_stops/migration.sql"
);
const SCHEMA = "migtest_rail_via_stops";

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

describe("migration 20261218161017 — rail via-stops", () => {
  let rows: Array<{ id: string; geometry: unknown; via_stops: unknown }>;

  beforeAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await prisma.$executeRawUnsafe(`CREATE SCHEMA ${SCHEMA}`);
    rows = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO ${SCHEMA}`);
      await tx.$executeRawUnsafe(
        `CREATE TABLE rail_journeys (id TEXT PRIMARY KEY, geometry JSONB)`
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO rail_journeys (id, geometry) VALUES ('r1', '[[8,50],[9,51]]'), ('r2', NULL)`
      );
      for (const sql of statements()) await tx.$executeRawUnsafe(sql);
      await tx.$executeRawUnsafe(
        `UPDATE rail_journeys SET via_stops = '[{"lat":50.5,"lon":9.6}]' WHERE id = 'r2'`
      );
      return tx.$queryRawUnsafe<typeof rows>(
        `SELECT id, geometry, via_stops FROM rail_journeys ORDER BY id`
      );
    });
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await prisma.$disconnect();
  });

  it("keeps every existing ride and its line, with no via-stops", () => {
    expect(rows.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(rows[0].geometry).toEqual([
      [8, 50],
      [9, 51],
    ]);
    expect(rows[0].via_stops).toBeNull();
  });

  it("lets a ride carry via-stops afterwards", () => {
    expect(rows[1].via_stops).toEqual([{ lat: 50.5, lon: 9.6 }]);
  });
});
