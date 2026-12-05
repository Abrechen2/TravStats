import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";
import { travTrackSwitches } from "../../services/travtrack/__tests__/switches";
import { makeUser, storePoint, wipeTravTrack } from "../../services/travtrack/__tests__/fixtures";
import { setLocationProvider } from "../../services/locationProvider/provider";

/**
 * ADR 0004 §5, P3: the three remaining users of a date's span read the UNION of its windows,
 * not the envelope — the stays list, the roadtrip takeover's overlap check and the smoothing
 * scope. Auckland 2 Dec to Los Angeles 1 Dec ("dateline-repeat"): 1 Dec has two disjoint windows
 * and the stretch 11:00Z–21:00Z between them is 2 Dec.
 */

const PREFIX = "travtrack-tld-union2-";
const AKL = "Pacific/Auckland";
const LA = "America/Los_Angeles";
const AT = (iso: string) => Date.parse(iso);

describe("TravTrack — the stays list, the takeover check and smoothing read a date's windows", () => {
  const switches = travTrackSwitches();
  let userId: string;
  let cookie: string;
  const HOLE = { from: AT("2026-12-01T12:00:00Z"), until: AT("2026-12-01T14:00:00Z") };
  const WINDOW = { from: AT("2026-12-01T21:30:00Z"), until: AT("2026-12-01T21:50:00Z") };

  const stay = (id: string, span: { from: number; until: number }) =>
    prisma.dawarichStay.create({
      data: {
        userId,
        fingerprint: id,
        sourceStartAt: new Date(span.from),
        sourceEndAt: new Date(span.until),
        sourceLat: 1,
        sourceLon: 1,
        status: "accepted",
        startAt: new Date(span.from),
        endAt: new Date(span.until),
        lat: 1,
        lon: 1,
        zone: LA,
        pointCount: 3,
        evidence: {},
        provider: "travtrack",
      },
    });
  const route = (name: string, span: { from: number; until: number }) =>
    prisma.tripRoute.create({
      data: {
        userId,
        name,
        mode: "road",
        kind: "roadtrip",
        trackFromAt: new Date(span.from),
        trackUntilAt: new Date(span.until),
      },
    });

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
    cookie = `auth_token=${generateToken(userId)}`;
  });

  beforeEach(async () => {
    await switches.set({ beta: true, config: true });
    await wipeTravTrack([userId]);
    await prisma.dawarichStay.deleteMany({ where: { userId } });
    await prisma.tripRoute.deleteMany({ where: { userId } });
    await prisma.travTrackCleanup.deleteMany({ where: { userId } });
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
    await prisma.dayRuleSpan.deleteMany({ where: { userId } });
    await prisma.homeZoneSpan.deleteMany({ where: { userId } });
    await prisma.userSettings.deleteMany({ where: { userId } });
    await prisma.userSettings.create({ data: { userId, data: { display: { timezone: AKL } } } });
    await setLocationProvider(userId, "travtrack");
    await prisma.homeZoneSpan.create({ data: { userId, fromAt: new Date(0), zone: AKL } });
    const here = { lat: -36.85, lon: 174.76 };
    const there = { lat: 34.05, lon: -118.24 };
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

  it("the stays list of 1 Dec leaves out a stay that lies only in the gap (2 Dec's)", async () => {
    const inGap = await stay("gap", HOLE);
    const inWindow = await stay("window", WINDOW);

    const res = await request(app)
      .get("/api/v1/travtrack/stays")
      .query({ status: "accepted", fromDay: "2026-12-01", toDay: "2026-12-01" })
      .set("Cookie", cookie);

    expect(res.status).toBe(200);
    const ids = res.body.stays.map((s: { id: string }) => s.id);
    expect(ids).toContain(inWindow.id);
    expect(ids).not.toContain(inGap.id);
  });

  it("a roadtrip takeover of 1 Dec is not refused for a ride that lies in the gap", async () => {
    await route("Fähre", HOLE);

    const res = await request(app)
      .post("/api/v1/roadtrips")
      .set("Cookie", cookie)
      .send({ name: "Tag 1", trackSpan: { fromDay: "2026-12-01", toDay: "2026-12-01" } });

    expect(res.status).toBe(201);
  });

  it("…but a ride inside one of its windows is still the same ride twice", async () => {
    await route("Schon da", WINDOW);

    const res = await request(app)
      .post("/api/v1/roadtrips")
      .set("Cookie", cookie)
      .send({ name: "Tag 1", trackSpan: { fromDay: "2026-12-01", toDay: "2026-12-01" } });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("TOUR_FROM_TRACK_OVERLAP");
  });

  it("smoothing 1 Dec is stored per window and never covers the gap, which is 2 Dec's", async () => {
    const res = await request(app)
      .put("/api/v1/travtrack/cleanup/smoothing")
      .set("Cookie", cookie)
      .send({ scope: "day", date: "2026-12-01", enabled: true });

    expect(res.status).toBe(200);
    const rows = await prisma.travTrackCleanup.findMany({
      where: { userId, kind: "smooth" },
      orderBy: { fromMs: "asc" },
    });
    expect(rows.map((r) => [Number(r.fromMs), Number(r.untilMs)])).toEqual([
      [AT("2026-11-30T11:00:00Z"), AT("2026-12-01T11:00:00Z")],
      [AT("2026-12-01T21:00:00Z"), AT("2026-12-02T04:00:00Z")],
    ]);
    for (const r of rows) {
      expect(Number(r.fromMs) <= HOLE.from && Number(r.untilMs) >= HOLE.until).toBe(false);
    }
    // And the choice reads back for the day: both windows are covered.
    const day = await request(app)
      .get("/api/v1/travtrack/day")
      .query({ date: "2026-12-01" })
      .set("Cookie", cookie);
    expect(day.body.cleanup.smoothing).toMatchObject({ on: true, from: "day" });
  });
});
