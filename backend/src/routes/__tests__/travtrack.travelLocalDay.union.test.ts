import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";
import { travTrackSwitches } from "../../services/travtrack/__tests__/switches";
import { makeUser, storePoint, wipeTravTrack } from "../../services/travtrack/__tests__/fixtures";
import { setLocationProvider } from "../../services/locationProvider/provider";
import { resolveSpan } from "../../services/travtrack/range";

/**
 * ADR 0004 §5, P2b: a date's instants are the UNION of its windows. Auckland 2 Dec to Los
 * Angeles 1 Dec (the date-line vector "dateline-repeat"): 1 Dec has two disjoint windows and
 * 2 Dec's first window sits between them. The envelope of 1 Dec holds 2 Dec's points.
 */

const PREFIX = "travtrack-tld-union-";
const AKL = "Pacific/Auckland";
const LA = "America/Los_Angeles";
const AT = (iso: string) => Date.parse(iso);

describe("TravTrack — a repeated date is the union of its windows, not their envelope", () => {
  const switches = travTrackSwitches();
  let userId: string;
  let cookie: string;

  const get = (path: string, query: Record<string, string>) =>
    request(app).get(`/api/v1/travtrack/${path}`).query(query).set("Cookie", cookie);

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
    cookie = `auth_token=${generateToken(userId)}`;
  });

  beforeEach(async () => {
    await switches.set({ beta: true, config: true });
    await wipeTravTrack([userId]);
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
    await prisma.dayRuleSpan.deleteMany({ where: { userId } });
    await prisma.homeZoneSpan.deleteMany({ where: { userId } });
    await prisma.userSettings.deleteMany({ where: { userId } });
    await prisma.userSettings.create({ data: { userId, data: { display: { timezone: AKL } } } });
    await setLocationProvider(userId, "travtrack");
    await prisma.homeZoneSpan.create({ data: { userId, fromAt: new Date(0), zone: AKL } });
    const here = { lat: -36.85, lon: 174.76 };
    const there = { lat: 34.05, lon: -118.24 };
    // (the Los Angeles evidence lapses six hours after its last fix, so 1 Dec ends at 04:00Z)
    // 1 Dec NZ morning (1 Dec), 2 Dec NZ night (2 Dec, between the two windows of 1 Dec), the
    // landing in Los Angeles (1 Dec again), and the evening after it (1 Dec).
    await storePoint(userId, { t: AT("2026-12-01T05:00:00Z"), ...here, zone: AKL });
    await storePoint(userId, { t: AT("2026-12-01T15:00:00Z"), ...here, zone: AKL });
    await storePoint(userId, { t: AT("2026-12-01T21:00:00Z"), ...there, zone: LA });
    await storePoint(userId, { t: AT("2026-12-01T22:00:00Z"), ...there, zone: LA });
  });

  afterAll(async () => {
    await switches.restore();
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  it("resolveSpan names the stretch of 2 Dec between the two windows of 1 Dec as a hole", async () => {
    const r = await resolveSpan(userId, { fromDay: "2026-12-01", toDay: "2026-12-01" });

    expect(r.from.toISOString()).toBe("2026-11-30T11:00:00.000Z");
    expect(r.to.toISOString()).toBe("2026-12-02T04:00:00.000Z");
    expect(r.holes).toEqual([
      { fromMs: AT("2026-12-01T11:00:00Z"), untilMs: AT("2026-12-01T21:00:00Z") },
    ]);
  });

  it("the summary, the delete preview and the day view count 1 Dec's three points, not four", async () => {
    const q = { fromDay: "2026-12-01", toDay: "2026-12-01" };

    expect((await get("summary", q)).body.pointCount).toBe(3);
    expect((await get("points/delete-preview", q)).body.points).toBe(3);
    expect((await get("day", { date: "2026-12-01" })).body.pointCount).toBe(3);
  });

  it("deleting 1 Dec leaves 2 Dec's point, and the tombstone does not cover it", async () => {
    const res = await request(app)
      .delete("/api/v1/travtrack/points")
      .query({ fromDay: "2026-12-01", toDay: "2026-12-01" })
      .set("Cookie", cookie);

    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(3);
    const left = await prisma.travTrackPoint.findMany({ where: { userId } });
    expect(left.map((p) => p.t.toISOString())).toEqual(["2026-12-01T15:00:00.000Z"]);
    const ranges = await prisma.travTrackDeletedRange.findMany({ where: { userId } });
    for (const r of ranges) {
      const covers =
        r.fromAt.getTime() <= AT("2026-12-01T15:00:00Z") &&
        r.toAt.getTime() > AT("2026-12-01T15:00:00Z");
      expect(covers).toBe(false);
    }
  });

  it("the export of 1 Dec holds three points", async () => {
    const res = await get("export", { fromDay: "2026-12-01", toDay: "2026-12-01", format: "json" });

    expect(res.status).toBe(200);
    const body = JSON.parse(res.text) as { segments?: unknown[][]; points?: unknown[] };
    const count = body.points
      ? body.points.length
      : (body.segments ?? []).reduce((n, s) => n + s.length, 0);
    expect(count).toBe(3);
  });
});
