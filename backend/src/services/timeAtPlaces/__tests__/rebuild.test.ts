import { prisma } from "../../../db";
import { setClockForTests } from "../../../shared/time/clock";
import { makeUser, wipeTravTrack } from "../../travtrack/__tests__/fixtures";
import { TIME_AT_PLACES_BIT } from "../../travtrack/dirtyDays";
import { rebuildTimeAtPlaces } from "../rebuild";
import { timeAtPlacesStats } from "../stats";

/**
 * Time at places on a seeded account (spec 2026-11-29): a Berlin week day with
 * home, a commute, the office with a lunch at McDonald's, a hotel night and a
 * customer. Rebuilt like the nightly job, then read as the statistics page does.
 */

const PREFIX = "time-at-places-";
const MIN = 60_000;
const M = 111_195;
const HOME = { lat: 52.5, lon: 13.3 };
const OFFICE = { lat: 52.545, lon: 13.3 }; // 5 km north
const MCD = { lat: 52.545 + 600 / M, lon: 13.3 };
const HOTEL = { lat: 48.137, lon: 11.575 };
const CUSTOMER = { lat: 48.15, lon: 11.58 };
/** Local Berlin wall clock (CEST, UTC+2) on a June day → instant. */
const at = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00+02:00`);

type P = { lat: number; lon: number };

describe("time at places — rebuild and statistics", () => {
  let userId: string;
  let rows: Array<{ t: number; lat: number; lon: number }> = [];

  const stay = (p: P, from: number, until: number, stepMin = 5) => {
    for (let t = from; t <= until; t += stepMin * MIN) rows.push({ t, ...p });
  };
  const move = (a: P, b: P, from: number, until: number, stepMin = 2) => {
    const n = Math.round((until - from) / (stepMin * MIN));
    for (let i = 1; i < n; i++) {
      const f = i / n;
      rows.push({
        t: from + i * stepMin * MIN,
        lat: a.lat + (b.lat - a.lat) * f,
        lon: a.lon + (b.lon - a.lon) * f,
      });
    }
  };

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
  });

  beforeEach(async () => {
    setClockForTests("2026-06-13T10:00:00Z");
    await wipeTravTrack([userId]);
    await prisma.timeAtPlaceSession.deleteMany({ where: { userId } });
    await prisma.timeAtPlaceDay.deleteMany({ where: { userId } });
    await prisma.timeAtPlaceState.deleteMany({ where: { userId } });
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
    await prisma.travTrackFixedPlace.deleteMany({ where: { userId } });
    await prisma.placeList.deleteMany({ where: { userId } });
    await prisma.placeVisit.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
    await prisma.lodgingStay.deleteMany({ where: { userId } });
    await prisma.lodging.deleteMany({ where: { userId } });
    await prisma.userSettings.deleteMany({ where: { userId } });
    await prisma.userSettings.create({
      data: {
        userId,
        data: {
          display: { timezone: "Europe/Berlin" },
          homePeriods: [
            {
              fromDate: "2020-01-01",
              toDate: null,
              residence: { name: "Zuhause", ...HOME },
              residenceConfirmed: true,
              airports: [{ code: "BER", primary: true }],
            },
          ],
        },
      },
    });
    await prisma.travTrackFixedPlace.create({
      data: {
        userId,
        name: "Büro",
        kind: "work",
        category: "office",
        ...OFFICE,
        radiusM: 75,
        zone: "Europe/Berlin",
      },
    });
    await prisma.travTrackFixedPlace.create({
      data: {
        userId,
        name: "Kunde Huber",
        kind: "custom",
        category: "customer",
        ...CUSTOMER,
        radiusM: 75,
        zone: "Europe/Berlin",
      },
    });
    const mcd = await prisma.place.create({
      data: { userId, name: "McDonald's Mitte", ...MCD, category: "food" },
    });
    const list = await prisma.placeList.create({ data: { userId, name: "McDonald's" } });
    await prisma.placeListEntry.create({ data: { listId: list.id, placeId: mcd.id } });
    await prisma.placeListBrandRule.create({
      data: { listId: list.id, userId, brandWikidataId: "Q38076", brandName: "McDonald's" },
    });
    await prisma.placeVisit.create({
      data: {
        userId,
        placeId: mcd.id,
        visitedAt: new Date(at("2026-06-10", "12:20")),
        visitedAtUtc: new Date(at("2026-06-10", "12:20")),
        visitedZone: "Europe/Berlin",
        purpose: "private",
      },
    });
    const hotel = await prisma.lodging.create({ data: { userId, name: "Hotel Isar", ...HOTEL } });
    await prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId: hotel.id,
        purpose: "business",
        checkIn: new Date("2026-06-11T00:00:00Z"),
        checkOut: new Date("2026-06-12T00:00:00Z"),
        checkInAt: new Date(at("2026-06-11", "15:00")),
        checkOutAt: new Date(at("2026-06-12", "11:00")),
        checkInDate: new Date("2026-06-11T00:00:00Z"),
        checkOutDate: new Date("2026-06-12T00:00:00Z"),
        stayZone: "Europe/Berlin",
        nights: 1,
        status: "completed",
      },
    });

    rows = [];
    const d = "2026-06-10";
    stay(HOME, at(d, "00:00"), at(d, "07:30"));
    move(HOME, OFFICE, at(d, "07:30"), at(d, "08:00"));
    stay(OFFICE, at(d, "08:00"), at(d, "12:00"));
    move(OFFICE, MCD, at(d, "12:00"), at(d, "12:06"));
    stay(MCD, at(d, "12:06"), at(d, "12:51"), 3);
    move(MCD, OFFICE, at(d, "12:51"), at(d, "12:57"));
    stay(OFFICE, at(d, "13:00"), at(d, "17:00"));
    move(OFFICE, HOME, at(d, "17:00"), at(d, "17:30"));
    stay(HOME, at(d, "17:30"), at(d, "23:55"));
    stay(HOTEL, at("2026-06-11", "20:00"), at("2026-06-12", "07:00"));
    stay(CUSTOMER, at("2026-06-12", "09:00"), at("2026-06-12", "11:00"));
    await prisma.travTrackPoint.createMany({
      data: rows.map((r, i) => ({
        userId,
        t: new Date(r.t),
        tS: Math.floor(r.t / 1000),
        lat: r.lat,
        lon: r.lon,
        accuracyM: 10,
        origin: "companion:phone-1",
        originRef: `tap-${i}`,
        deviceId: "phone-1",
      })),
    });
    for (const day of ["2026-06-09", "2026-06-10", "2026-06-11", "2026-06-12"]) {
      // Best source scored (bit 16), time at places still to run.
      await prisma.travTrackDirtyDay.create({
        data: { userId, day: new Date(`${day}T00:00:00Z`), version: 1n, done: 16 },
      });
    }
  });

  afterAll(async () => {
    setClockForTests(null);
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  it("derives sessions by precedence and acknowledges every day it rebuilt", async () => {
    const r = await rebuildTimeAtPlaces(userId);
    expect(r.days).toBe(4);
    const sessions = await prisma.timeAtPlaceSession.findMany({
      where: { userId },
      orderBy: { fromAt: "asc" },
    });
    expect(sessions.map((s) => `${s.tier}:${s.category ?? "-"}`)).toEqual([
      "fixedPlace:home",
      "fixedPlace:office",
      "visit:place",
      "fixedPlace:office",
      "fixedPlace:home",
      "lodging:lodging",
      "fixedPlace:customer",
    ]);
    const visit = sessions.find((s) => s.tier === "visit")!;
    expect(visit.purpose).toBe("private");
    // Office presence alone never implies business.
    expect(sessions.filter((s) => s.category === "office").every((s) => s.purpose === null)).toBe(
      true
    );
    const done = await prisma.travTrackDirtyDay.findMany({ where: { userId } });
    expect(done.every((d) => (d.done & TIME_AT_PLACES_BIT) !== 0)).toBe(true);
  });

  it("allocates every instant of a day once: the purpose keys add up to all", async () => {
    await rebuildTimeAtPlaces(userId);
    const day = await prisma.timeAtPlaceDay.findUnique({
      where: { userId_day: { userId, day: new Date("2026-06-10T00:00:00Z") } },
    });
    const t = day!.totals as Record<string, number>;
    const purposes = ["business", "private", "mixed", "unknown"].reduce(
      (n, k) => n + (t[`purpose:${k}`] ?? 0),
      0
    );
    expect(purposes).toBe(t.all);
    expect(t["cat:office"]).toBe(8 * 60 * MIN);
    expect(t["max:cat:office"]).toBe(4 * 60 * MIN);
    expect(t["commute:homeOffice"]).toBe(60 * MIN);
  });

  it("a rebuild is idempotent", async () => {
    await rebuildTimeAtPlaces(userId);
    await prisma.$executeRaw`UPDATE travtrack_dirty_days SET done = 16 WHERE user_id = ${userId}`;
    await rebuildTimeAtPlaces(userId);
    expect(await prisma.timeAtPlaceSession.count({ where: { userId } })).toBe(7);
  });

  it("each statistic on the seeded account, with its coverage", async () => {
    await rebuildTimeAtPlaces(userId);
    const s = await timeAtPlacesStats(userId, 2026);
    expect(s.coverage).toEqual({ measuredDays: 3, totalDays: 4 });
    expect(s.office.value).toMatchObject({
      days: 1,
      totalMs: 8 * 60 * MIN,
      typicalBlockMs: 4 * 60 * MIN,
      sessions: 2,
    });
    expect(s.office.days).toEqual(["2026-06-10"]);
    expect(s.home.value!.totalMs).toBeGreaterThan(13 * 60 * MIN);
    expect(s.hotels.stays[0].value).toEqual({ nights: 1, presenceMs: 11 * 60 * MIN });
    expect(s.customers.value!.customers).toEqual([
      { name: "Kunde Huber", ms: 2 * 60 * MIN, days: 1, sessions: 1 },
    ]);
    expect(s.budget.value!.private).toBe(45 * MIN);
    expect(s.budget.value!.business).toBe(11 * 60 * MIN);
    expect(s.habits[0]).toMatchObject({ name: "McDonald's", visits: 1, hoursMs: 45 * MIN });
    expect(s.habits[0].favourites[0]).toMatchObject({ name: "McDonald's Mitte", visits: 1 });
    expect(s.commute.value).toMatchObject({
      commuteMs: 60 * MIN,
      legs: 2,
      minutesPerOfficeHour: 7.5,
    });
    expect(s.freshness.pendingDays).toBe(0);
  });

  it("daily[] gives one entry per day of the year so far, null (never 0) with a reason where unmeasured", async () => {
    await rebuildTimeAtPlaces(userId);
    const s = await timeAtPlacesStats(userId, 2026);
    expect(s.daily).toHaveLength(s.coverage.totalDays);
    expect(s.daily.every((d) => d.day >= "2026-01-01" && d.day <= "2026-12-31")).toBe(true);
    const measured = s.daily.filter((d) => d.measuredMs !== null);
    expect(measured).toHaveLength(s.coverage.measuredDays);
    const office = s.daily.find((d) => d.day === "2026-06-10")!;
    expect(office.officeMs).toBe(8 * 60 * MIN);
    expect(office.reason).toBeNull();
    const unmeasured = s.daily.filter((d) => d.measuredMs === null);
    expect(unmeasured.length).toBeGreaterThan(0);
    for (const d of unmeasured) {
      expect(d).toMatchObject({ homeMs: null, officeMs: null, reason: "noData" });
    }
  });

  it("daily[] leaves home and office null with noPlace when the account has no such place", async () => {
    await rebuildTimeAtPlaces(userId);
    await prisma.travTrackFixedPlace.deleteMany({ where: { userId, category: "office" } });
    const s = await timeAtPlacesStats(userId, 2026);
    const day = s.daily.find((d) => d.measuredMs !== null)!;
    expect(day.officeMs).toBeNull();
    expect(day.homeMs).not.toBeNull();
  });

  it("abstains with null, never 0, when the year was barely measured", async () => {
    await rebuildTimeAtPlaces(userId);
    setClockForTests("2026-11-29T10:00:00Z");
    const s = await timeAtPlacesStats(userId, 2026);
    expect(s.office.value).toBeNull();
    expect(s.office.reason).toBe("thinCoverage");
    expect(s.home.value).toBeNull();
    expect(s.coverage.measuredDays).toBe(3);
  });

  it("a year without any measured day abstains as noData", async () => {
    const s = await timeAtPlacesStats(userId, 2026);
    expect(s.office.value).toBeNull();
    expect(s.office.reason).toBe("noData");
  });

  it("new points that extend yesterday's stay into today keep today's time (codex P2)", async () => {
    await rebuildTimeAtPlaces(userId);
    const more: typeof rows = [];
    for (let t = at("2026-06-11", "00:00"); t <= at("2026-06-11", "06:00"); t += 5 * MIN) {
      more.push({ t, ...HOME });
    }
    await prisma.travTrackPoint.createMany({
      data: more.map((r, i) => ({
        userId,
        t: new Date(r.t),
        tS: Math.floor(r.t / 1000),
        lat: r.lat,
        lon: r.lon,
        accuracyM: 10,
        origin: "companion:phone-1",
        originRef: `more-${i}`,
        deviceId: "phone-1",
      })),
      skipDuplicates: true,
    });
    await prisma.travTrackDirtyDay.update({
      where: { userId_day: { userId, day: new Date("2026-06-11T00:00:00Z") } },
      data: { done: 16, version: 2n },
    });
    await rebuildTimeAtPlaces(userId);
    const day = await prisma.timeAtPlaceDay.findUnique({
      where: { userId_day: { userId, day: new Date("2026-06-11T00:00:00Z") } },
    });
    expect((day!.totals as Record<string, number>)["cat:home"]).toBe(6 * 60 * MIN);
  });

  it("a capped read never replaces stored rows with part of them; the day stays pending (codex P1)", async () => {
    await rebuildTimeAtPlaces(userId);
    expect(await prisma.timeAtPlaceSession.count({ where: { userId } })).toBe(7);
    await prisma.$executeRaw`UPDATE travtrack_dirty_days SET done = 16 WHERE user_id = ${userId}`;
    const r = await rebuildTimeAtPlaces(userId, { readCap: 100 });
    expect(r.truncated).toBe(true);
    expect(await prisma.timeAtPlaceSession.count({ where: { userId } })).toBe(7);
    const state = await prisma.timeAtPlaceState.findUnique({ where: { userId } });
    expect(state?.lastErrorKind).toBe("read");
    const s = await timeAtPlacesStats(userId, 2026);
    expect(s.freshness.pendingDays).toBeGreaterThan(0);
    expect(s.freshness.truncated).toBe(true);
  });
});
