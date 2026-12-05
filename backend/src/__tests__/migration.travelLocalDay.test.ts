import fs from "fs";
import path from "path";

import { prisma } from "../db";
import { dayWindows, ruleAt } from "../shared/time/travelDay";

/**
 * Migration 20261205120000 (ADR 0004, P1) adds the facts the travel-local day
 * reads. Its promise is "the past is unchanged": every row that existed keeps
 * its value, no day row is written, and every old date still has the window it
 * had — now through one seeded home span and one cutover per account.
 *
 * The file is replayed against a SCRATCH schema holding the pre-migration shape
 * with real rows in it (template: migration.loyaltyMemberships.test.ts).
 */

const MIGRATION = path.join(
  __dirname,
  "../../prisma/migrations/20261205120000_travel_local_day/migration.sql"
);
const SCHEMA = "migtest_travelday";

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

/** The tables as `20261204221336_pre_upgrade_dump_keep` left them (only the columns the migration touches or reads). */
const PRE_MIGRATION = [
  `CREATE TABLE users (id TEXT PRIMARY KEY)`,
  `CREATE TABLE user_settings (user_id TEXT PRIMARY KEY, data JSONB NOT NULL)`,
  `CREATE TABLE travtrack_points (
     id TEXT PRIMARY KEY, user_id TEXT NOT NULL, t TIMESTAMP(3) NOT NULL, lat DOUBLE PRECISION NOT NULL, lon DOUBLE PRECISION NOT NULL)`,
  `CREATE TABLE travtrack_day_sources (
     user_id TEXT NOT NULL, day DATE NOT NULL, zone TEXT NOT NULL,
     from_at TIMESTAMP(3) NOT NULL, until_at TIMESTAMP(3) NOT NULL,
     override_source TEXT, PRIMARY KEY (user_id, day))`,
  `CREATE TABLE country_days (
     id TEXT PRIMARY KEY, user_id TEXT NOT NULL, date TIMESTAMP(3) NOT NULL,
     country_code TEXT NOT NULL, source TEXT NOT NULL, point_count INTEGER NOT NULL)`,
  `CREATE UNIQUE INDEX country_days_user_id_date_country_code_source_key
     ON country_days(user_id, date, country_code, source)`,
  `INSERT INTO users (id) VALUES ('berlin'), ('newyork'), ('unset'), ('garbage')`,
  `INSERT INTO user_settings (user_id, data) VALUES
     ('berlin', '{"display": {"timezone": "Europe/Berlin"}}'),
     ('newyork', '{"display": {"timezone": "America/New_York"}}'),
     ('garbage', '{"display": {"timezone": "Not/AZone"}}')`,
  `INSERT INTO travtrack_points (id, user_id, t, lat, lon) VALUES
     ('p1', 'berlin', '2026-11-20 10:00:00', 52.5, 13.4),
     ('p2', 'berlin', '2026-11-20 23:30:00', 52.5, 13.4)`,
  // A flight-only day (no points that day) and a day with the user's own choice.
  `INSERT INTO travtrack_day_sources (user_id, day, zone, from_at, until_at, override_source) VALUES
     ('berlin', '2026-11-20', 'Europe/Berlin', '2026-11-19 23:00:00', '2026-11-20 23:00:00', NULL),
     ('berlin', '2026-11-21', 'Europe/Berlin', '2026-11-20 23:00:00', '2026-11-21 23:00:00', 'gpx'),
     ('newyork', '2026-11-20', 'America/New_York', '2026-11-20 05:00:00', '2026-11-21 05:00:00', NULL)`,
  `INSERT INTO country_days (id, user_id, date, country_code, source, point_count) VALUES
     ('c1', 'berlin', '2026-11-20', 'DE', 'travtrack-inferred', 40),
     ('c2', 'berlin', '2026-11-20', 'DE', 'dawarich', 7),
     ('c3', 'berlin', '2026-11-21', 'PL', 'travtrack-inferred', 3)`,
];

type Row = Record<string, unknown>;

describe("migration 20261205120000 — travel-local day facts", () => {
  let after: {
    homeSpans: Row[];
    cutovers: Row[];
    daySources: Row[];
    countryDays: Row[];
    points: Row[];
    twoCutoversRejected: boolean;
    badRuleRejected: boolean;
    duplicateKeyRejected: boolean;
    secondRunWrites: number;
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
      const homeSpans = await read(
        `SELECT user_id, from_at, zone FROM home_zone_spans ORDER BY user_id`
      );
      const cutovers = await read(
        `SELECT user_id, kind, from_at, until_at, trip_id FROM day_rule_spans ORDER BY user_id`
      );
      const daySources = await read(
        `SELECT user_id, day::text AS day, zone, from_at, until_at, override_source, windows, zone_changes, rule_version
           FROM travtrack_day_sources ORDER BY user_id, day`
      );
      const countryDays = await read(
        `SELECT id, user_id, date, country_code, source, point_count, day_rule FROM country_days ORDER BY id`
      );
      const points = await read(`SELECT id, zone FROM travtrack_points ORDER BY id`);

      // The data step is idempotent: running it again writes nothing.
      const dataStatements = all.filter((s) =>
        /^INSERT INTO "(home_zone_spans|day_rule_spans)"/.test(s)
      );
      let secondRunWrites = 0;
      for (const sql of dataStatements) secondRunWrites += Number(await tx.$executeRawUnsafe(sql));

      const rejects = async (sql: string): Promise<boolean> => {
        await tx.$executeRawUnsafe(`SAVEPOINT probe`);
        let rejected = false;
        try {
          await tx.$executeRawUnsafe(sql);
        } catch {
          rejected = true;
        }
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT probe`);
        return rejected;
      };
      const twoCutoversRejected = await rejects(
        `INSERT INTO day_rule_spans (id, user_id, kind, from_at) VALUES ('x', 'berlin', 'cutover', now())`
      );
      const badRuleRejected = await rejects(
        `INSERT INTO country_days (id, user_id, date, country_code, source, point_count, day_rule)
           VALUES ('bad', 'berlin', '2026-11-25', 'DE', 'x', 1, 'sometimes')`
      );
      const duplicateKeyRejected = await rejects(
        `INSERT INTO country_days (id, user_id, date, country_code, source, point_count)
           VALUES ('dup', 'berlin', '2026-11-20', 'DE', 'travtrack-inferred', 1)`
      );
      return {
        homeSpans,
        cutovers,
        daySources,
        countryDays,
        points,
        twoCutoversRejected,
        badRuleRejected,
        duplicateKeyRejected,
        secondRunWrites,
      };
    });
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  });

  it("seeds one since-ever home span per account in its profile zone, UTC when it names none", () => {
    const zones = Object.fromEntries(after.homeSpans.map((r) => [r.user_id, r.zone]));
    expect(zones).toEqual({
      berlin: "Europe/Berlin",
      newyork: "America/New_York",
      unset: "UTC",
      garbage: "UTC",
    });
    for (const r of after.homeSpans) {
      expect((r.from_at as Date).toISOString()).toBe("1970-01-01T00:00:00.000Z");
    }
  });

  it("writes exactly one cutover per account, at a profile-local midnight after now", () => {
    expect(after.cutovers.map((r) => r.user_id)).toEqual(["berlin", "garbage", "newyork", "unset"]);
    for (const r of after.cutovers) {
      expect(r.kind).toBe("cutover");
      expect(r.until_at).toBeNull();
      expect(r.trip_id).toBeNull();
      const at = (r.from_at as Date).getTime();
      expect(at).toBeGreaterThan(Date.now());
      expect(at).toBeLessThanOrEqual(Date.now() + 25 * 3_600_000);
    }
    const berlin = after.cutovers.find((r) => r.user_id === "berlin")!;
    const wall = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Berlin",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(berlin.from_at as Date);
    expect(wall).toBe("00:00");
  });

  it("keeps every old row as it was: day sources untouched, country days stay UTC, points get no zone", () => {
    expect(after.daySources).toEqual([
      expect.objectContaining({
        user_id: "berlin",
        day: "2026-11-20",
        zone: "Europe/Berlin",
        override_source: null,
        windows: null,
        zone_changes: null,
        rule_version: 0,
      }),
      expect.objectContaining({ user_id: "berlin", day: "2026-11-21", override_source: "gpx" }),
      expect.objectContaining({ user_id: "newyork", day: "2026-11-20", zone: "America/New_York" }),
    ]);
    expect(
      after.countryDays.map((r) => [r.id, r.country_code, r.source, r.point_count, r.day_rule])
    ).toEqual([
      ["c1", "DE", "travtrack-inferred", 40, "utc"],
      ["c2", "DE", "dawarich", 7, "utc"],
      ["c3", "PL", "travtrack-inferred", 3, "utc"],
    ]);
    expect(after.points).toEqual([
      { id: "p1", zone: null },
      { id: "p2", zone: null },
    ]);
  });

  it("gives every old day the window it was stored with, through the seeded span and the cutover", () => {
    const timelineOf = (user: string) => ({
      homeSpans: after.homeSpans
        .filter((r) => r.user_id === user)
        .map((r) => ({ fromAt: null, zone: r.zone as string })),
    });
    const rulesOf = (user: string) => ({
      cutoverAt: (after.cutovers.find((r) => r.user_id === user)!.from_at as Date).toISOString(),
    });
    for (const d of after.daySources) {
      const user = d.user_id as string;
      const { windows } = dayWindows(d.day as string, timelineOf(user), rulesOf(user));
      expect(windows).toEqual([
        {
          fromAt: (d.from_at as Date).toISOString(),
          untilAt: (d.until_at as Date).toISOString(),
          zone: d.zone,
          rule: "legacy",
        },
      ]);
    }
    expect(ruleAt(rulesOf("berlin"), "2026-11-21T12:00:00Z")).toBe("legacy");
  });

  it("refuses a second cutover, an unknown day rule and a country day twice, and is idempotent", () => {
    expect(after.twoCutoversRejected).toBe(true);
    expect(after.badRuleRejected).toBe(true);
    expect(after.duplicateKeyRejected).toBe(true);
    expect(after.secondRunWrites).toBe(0);
  });
});
