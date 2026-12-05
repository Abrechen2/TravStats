import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";
import { setClockForTests } from "../../shared/time/clock";
import { travTrackSwitches } from "../../services/travtrack/__tests__/switches";
import { makeUser, storePoint, wipeTravTrack } from "../../services/travtrack/__tests__/fixtures";
import { ingestTravTrackPoints } from "../../services/travtrack/ingest";
import { projectDaySources } from "../../services/travtrack/bestSource/store";
import { recordHomeZone } from "../../services/settings/homeZoneSpans";
import { resolveSpan } from "../../services/travtrack/range";
import { ruleDaysOfUtcDay } from "../../services/travtrack/travelDay/read";
import { projectMonths } from "../../services/travtrack/months/project";
import { COUNTRY_DAYS_BIT } from "../../services/travtrack/dirtyDays";
import { setLocationProvider } from "../../services/locationProvider/provider";

/**
 * ADR 0004, phase P2: the travel-local day inside the TravTrack projections.
 * The caribbean evening of companion#143: Berlin profile, phone on UTC-4.
 */

const PREFIX = "travtrack-tld-";
const MIN = 60_000;
const HOUR = 60 * MIN;
const PR = "America/Puerto_Rico";
const SJU = { lat: 18.4655, lon: -66.1057 };
const BERLIN = { lat: 52.52, lon: 13.405 };

describe("TravTrack — the travel-local day", () => {
  const switches = travTrackSwitches();
  let userId: string;
  let cookie: string;

  const day = (date: string) =>
    request(app).get("/api/v1/travtrack/day").query({ date }).set("Cookie", cookie);

  const cutoverAt = async (iso: string) =>
    prisma.dayRuleSpan.create({ data: { userId, kind: "cutover", fromAt: new Date(iso) } });

  /** An hourly track on one device zone: San Juan unless told otherwise. */
  const prPoints = async (
    fromIso: string,
    hours: number,
    zone = PR,
    at: { lat: number; lon: number } = SJU
  ) => {
    const from = Date.parse(fromIso);
    for (let i = 0; i < hours; i++) {
      await storePoint(userId, { t: from + i * HOUR, ...at, zone });
    }
  };

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
    cookie = `auth_token=${generateToken(userId)}`;
  });

  beforeEach(async () => {
    await switches.set({ beta: true, config: true });
    await wipeTravTrack([userId]);
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
    await prisma.travTrackMonthValue.deleteMany({ where: { userId } });
    await prisma.dayRuleSpan.deleteMany({ where: { userId } });
    await prisma.homeZoneSpan.deleteMany({ where: { userId } });
    await prisma.userSettings.deleteMany({ where: { userId } });
    await prisma.userSettings.create({
      data: { userId, data: { display: { timezone: "Europe/Berlin" } } },
    });
    await setLocationProvider(userId, "travtrack");
    await prisma.homeZoneSpan.create({
      data: { userId, fromAt: new Date(0), zone: "Europe/Berlin" },
    });
  });

  afterEach(() => setClockForTests(null));

  afterAll(async () => {
    await switches.restore();
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  it("the day view of a post-cutover account cuts 30 Nov at 00:00 on the phone's clock, not Berlin's", async () => {
    // The evening before already on San Juan time, so no home-zone hour opens the day.
    await prPoints("2026-11-29T12:00:00Z", 40);

    const res = await day("2026-11-30");

    expect(res.status).toBe(200);
    expect(res.body.zone).toBe(PR);
    expect(res.body.zoneSource).toBe("device");
    expect(res.body.dayRule).toBe("local");
    expect(res.body.windows).toEqual([
      {
        fromAt: "2026-11-30T04:00:00.000Z",
        untilAt: "2026-12-01T04:00:00.000Z",
        zone: PR,
        rule: "local",
      },
    ]);
    // The Berlin cut would have started the day at 2026-11-29T23:00Z.
    expect(res.body.pointCount).toBe(24);
  });

  it("an account before its cutover keeps the profile cut, labelled legacy", async () => {
    await cutoverAt("2027-01-01T00:00:00Z");
    await prPoints("2026-11-29T12:00:00Z", 40);

    const res = await day("2026-11-30");

    expect(res.body.zone).toBe("Europe/Berlin");
    expect(res.body.zoneSource).toBe("home");
    expect(res.body.dayRule).toBe("legacy");
    expect(res.body.windows[0]).toMatchObject({
      fromAt: "2026-11-29T23:00:00.000Z",
      untilAt: "2026-11-30T23:00:00.000Z",
      rule: "legacy",
    });
  });

  it("a date the clock skipped across the date line answers no window", async () => {
    // Honolulu until 09:59Z, then the next fix is on Kiritimati (UTC+14): 1 Dec HST never begins.
    const honolulu = { lat: 21.3, lon: -157.8 };
    await prPoints("2026-11-30T12:00:00Z", 22, "Pacific/Honolulu", honolulu);
    await storePoint(userId, {
      t: Date.parse("2026-12-01T09:59:00Z"),
      ...honolulu,
      zone: "Pacific/Honolulu",
    });
    await prPoints("2026-12-01T10:00:00Z", 10, "Pacific/Kiritimati", { lat: 1.87, lon: -157.4 });

    const skipped = await day("2026-12-01");

    expect(skipped.status).toBe(200);
    expect(skipped.body.windows).toEqual([]);
    expect(skipped.body.pointCount).toBe(0);
  });

  it("ruleDaysOfUtcDay names every date whose windows touch the UTC day", async () => {
    await prPoints("2026-11-29T12:00:00Z", 60);

    expect(await ruleDaysOfUtcDay(userId, "2026-11-30")).toEqual(["2026-11-29", "2026-11-30"]);
  });

  it("a stored point at 23:30Z on D marks D-1 .. D+8 dirty", async () => {
    await ingestTravTrackPoints({
      userId,
      deviceId: "phone-1",
      uploadId: "tld-dirty",
      points: [
        { id: "p1", t: "2026-11-20T23:30:00Z", lat: SJU.lat, lon: SJU.lon, accuracy: 10, zone: PR },
      ],
    });

    const days = (
      await prisma.travTrackDirtyDay.findMany({ where: { userId }, orderBy: { day: "asc" } })
    ).map((r) => r.day.toISOString().slice(0, 10));

    expect(days).toEqual([
      "2026-11-19",
      "2026-11-20",
      "2026-11-21",
      "2026-11-22",
      "2026-11-23",
      "2026-11-24",
      "2026-11-25",
      "2026-11-26",
      "2026-11-27",
      "2026-11-28",
    ]);
  });

  it("a home zone change re-marks the days from its fromAt on and none before it", async () => {
    await prisma.homeZoneSpan.deleteMany({ where: { userId } });
    await recordHomeZone(userId, "Europe/Berlin", new Date("2026-09-01T10:00:00Z"));
    await storePoint(userId, { t: Date.parse("2026-10-05T12:00:00Z"), ...BERLIN });
    await storePoint(userId, { t: Date.parse("2026-12-05T12:00:00Z"), ...BERLIN });
    await storePoint(userId, { t: Date.parse("2026-12-06T12:00:00Z"), ...BERLIN });
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });

    await recordHomeZone(userId, "America/New_York", new Date("2026-12-05T10:00:00Z"));

    const days = (
      await prisma.travTrackDirtyDay.findMany({ where: { userId }, orderBy: { day: "asc" } })
    ).map((r) => r.day.toISOString().slice(0, 10));
    expect(days).toEqual(["2026-12-05", "2026-12-06"]);
  });

  it("dropping the derived day-source columns and rebuilding gives the same windows", async () => {
    await prPoints("2026-11-29T12:00:00Z", 40);
    await prisma.travTrackDirtyDay.upsert({
      where: { userId_day: { userId, day: new Date("2026-11-30T00:00:00Z") } },
      create: { userId, day: new Date("2026-11-30T00:00:00Z"), version: 1, done: 0 },
      update: { done: 0 },
    });

    await projectDaySources(userId);
    const stored = await prisma.travTrackDaySource.findUniqueOrThrow({
      where: { userId_day: { userId, day: new Date("2026-11-30T00:00:00Z") } },
    });
    expect(stored.ruleVersion).toBeGreaterThan(0);
    const first = { windows: stored.windows, zoneChanges: stored.zoneChanges };
    expect(first.windows).toEqual([
      {
        fromAt: "2026-11-30T04:00:00.000Z",
        untilAt: "2026-12-01T04:00:00.000Z",
        zone: PR,
        rule: "local",
      },
    ]);

    await prisma.travTrackDaySource.deleteMany({ where: { userId } });
    await prisma.travTrackDirtyDay.updateMany({ where: { userId }, data: { done: 0 } });
    await projectDaySources(userId);

    const rebuilt = await prisma.travTrackDaySource.findUniqueOrThrow({
      where: { userId_day: { userId, day: new Date("2026-11-30T00:00:00Z") } },
    });
    expect({ windows: rebuilt.windows, zoneChanges: rebuilt.zoneChanges }).toEqual(first);
    expect((await day("2026-11-30")).body.windows).toEqual(first.windows);
  });

  it("GET /time/current-zone answers the phone's zone and the date there; the header is display only", async () => {
    setClockForTests("2026-12-01T01:30:00Z");
    await prPoints("2026-11-30T20:00:00Z", 5);

    const res = await request(app).get("/api/v1/time/current-zone").set("Cookie", cookie);

    expect(res.status).toBe(200);
    // 21:30 on 30 Nov in San Juan; Berlin would already say 1 Dec.
    expect(res.body).toMatchObject({
      zone: PR,
      source: "device",
      today: "2026-11-30",
      homeZone: "Europe/Berlin",
    });

    const header = await request(app)
      .get("/api/v1/time/current-zone")
      .set("Cookie", cookie)
      .set("X-Client-Zone", "Asia/Tokyo");
    expect(header.body).toMatchObject({
      zone: "Asia/Tokyo",
      source: "device",
      today: "2026-12-01",
    });
    const ignored = await request(app)
      .get("/api/v1/time/current-zone")
      .set("Cookie", cookie)
      .set("X-Client-Zone", "Mars/Olympus");
    expect(ignored.body.zone).toBe(PR);
  });

  it("current-zone before the cutover is the home zone", async () => {
    setClockForTests("2026-12-01T01:30:00Z");
    await cutoverAt("2026-12-02T00:00:00Z");
    await prPoints("2026-11-30T20:00:00Z", 5);

    const res = await request(app).get("/api/v1/time/current-zone").set("Cookie", cookie);

    expect(res.body).toMatchObject({ zone: "Europe/Berlin", source: "home", today: "2026-12-01" });
  });

  it("a range of days is cut on the travel-local days from the cutover", async () => {
    await prPoints("2026-11-29T12:00:00Z", 60);

    const span = await resolveSpan(userId, { fromDay: "2026-11-30", toDay: "2026-11-30" });

    expect(span.from.toISOString()).toBe("2026-11-30T04:00:00.000Z");
    expect(span.to.toISOString()).toBe("2026-12-01T04:00:00.000Z");
  });

  it("month values count a fix at 02:00Z on 1 Dec on 30 Nov once the cutover is behind it, and on 1 Dec before it", async () => {
    const mark = async () => {
      await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
      for (const d of ["2026-11-30", "2026-12-01"]) {
        await prisma.travTrackDirtyDay.create({
          data: { userId, day: new Date(`${d}T00:00:00Z`), version: 1, done: COUNTRY_DAYS_BIT },
        });
      }
    };
    await storePoint(userId, { t: Date.parse("2026-12-01T02:00:00Z"), ...SJU, zone: PR });
    await storePoint(userId, {
      t: Date.parse("2026-12-01T02:10:00Z"),
      lat: SJU.lat + 0.001,
      lon: SJU.lon,
      zone: PR,
    });
    await mark();
    await projectMonths(userId);
    const november = await prisma.travTrackMonthValue.findUnique({
      where: { userId_month: { userId, month: new Date("2026-11-01T00:00:00Z") } },
    });
    expect(Object.keys(november!.dayValues as object)).toEqual(["2026-11-30"]);

    // The same history under an account whose cutover lies after it stays on UTC days.
    await prisma.travTrackMonthValue.deleteMany({ where: { userId } });
    await cutoverAt("2027-01-01T00:00:00Z");
    await mark();
    await projectMonths(userId);
    const december = await prisma.travTrackMonthValue.findUnique({
      where: { userId_month: { userId, month: new Date("2026-12-01T00:00:00Z") } },
    });
    expect(Object.keys(december!.dayValues as object)).toEqual(["2026-12-01"]);
  });
});
