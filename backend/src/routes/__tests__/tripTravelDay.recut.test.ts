import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";
import { setClockForTests } from "../../shared/time/clock";
import { travTrackSwitches } from "../../services/travtrack/__tests__/switches";
import { makeUser, storePoint, wipeTravTrack } from "../../services/travtrack/__tests__/fixtures";
import { setLocationProvider } from "../../services/locationProvider/provider";
import { projectTravTrackCountryDays } from "../../services/travtrack/countryProjection";
import { COUNTRY_DAY_REDUCER_VERSION } from "../../services/dawarich/countryDaySweep";

/**
 * ADR 0004 P3: "Tag N von M" on a trip follows the traveller's wall (test 3), and the per-trip
 * re-cut is a preview, a confirmed apply and an undo (test 9). The caribbean evening of
 * companion#143: Berlin profile, phone on UTC-4.
 */

const PREFIX = "trip-travelday-recut-";
const HOUR = 3_600_000;
const PR = "America/Puerto_Rico";
const SJU = { lat: 18.4655, lon: -66.1057 };

describe("trips — travelDay and the travel-local re-cut", () => {
  const switches = travTrackSwitches();
  let userId: string;
  let otherId: string;
  let cookie: string;
  let otherCookie: string;
  let tripId: string;

  const prPoints = async (fromIso: string, hours: number, zone = PR) => {
    const from = Date.parse(fromIso);
    for (let i = 0; i < hours; i++) await storePoint(userId, { t: from + i * HOUR, ...SJU, zone });
  };
  const recut = (body: object, as = cookie, id = tripId) =>
    request(app).post(`/api/v1/trips/${id}/day-rule/recut`).set("Cookie", as).send(body);
  const spans = () =>
    prisma.dayRuleSpan.findMany({
      where: { userId },
      orderBy: [{ kind: "asc" }, { fromAt: "asc" }],
      select: { kind: true, fromAt: true, untilAt: true, tripId: true },
    });
  const dirtyCount = () => prisma.travTrackDirtyDay.count({ where: { userId } });
  const countryDays = async () =>
    (
      await prisma.countryDay.findMany({
        where: { userId, source: "travtrack" },
        orderBy: [{ date: "asc" }, { dayRule: "asc" }],
        select: { date: true, dayRule: true, pointCount: true },
      })
    ).map((r) => [r.date.toISOString().slice(0, 10), r.dayRule, r.pointCount]);
  const project = async () => {
    await prisma.travTrackDerivationState.upsert({
      where: { userId },
      create: { userId, countryReducerVersion: COUNTRY_DAY_REDUCER_VERSION },
      update: { countryReducerVersion: COUNTRY_DAY_REDUCER_VERSION, lastErrorKind: null },
    });
    await projectTravTrackCountryDays(userId, { countryAt: () => "PR" });
  };

  const makeTrip = async (startDay: string, endDay: string) =>
    (
      await prisma.trip.create({
        data: {
          userId,
          name: "Karibik",
          startDate: new Date(`${startDay}T00:00:00Z`),
          endDate: new Date(`${endDay}T00:00:00Z`),
          startDay: new Date(`${startDay}T00:00:00Z`),
          endDay: new Date(`${endDay}T00:00:00Z`),
        },
      })
    ).id;

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
    otherId = await makeUser(`${PREFIX}b`);
    cookie = `auth_token=${generateToken(userId)}`;
    otherCookie = `auth_token=${generateToken(otherId)}`;
  });

  beforeEach(async () => {
    await switches.set({ beta: true, config: true });
    await wipeTravTrack([userId]);
    await prisma.trip.deleteMany({ where: { userId } });
    await prisma.countryDay.deleteMany({ where: { userId } });
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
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

  describe("travelDay on a trip", () => {
    beforeEach(async () => {
      await prisma.dayRuleSpan.create({
        data: { userId, kind: "cutover", fromAt: new Date("2026-11-01T00:00:00Z") },
      });
      tripId = await makeTrip("2026-11-30", "2026-12-04");
      // The phone on San Juan time up to 23:00Z.
      await prPoints("2026-11-30T12:00:00Z", 12);
    });

    it("Monday 19:22 at UTC-4 is day 1 of 5, not day 2 (Berlin's Tuesday)", async () => {
      setClockForTests(new Date("2026-11-30T23:22:00Z"));

      const detail = await request(app).get(`/api/v1/trips/${tripId}`).set("Cookie", cookie);
      const list = await request(app).get("/api/v1/trips").set("Cookie", cookie);

      expect(detail.status).toBe(200);
      expect(detail.body.trip.travelDay).toEqual({ n: 1, m: 5, today: "2026-11-30", zone: PR });
      expect(list.body.trips.find((t: { id: string }) => t.id === tripId).travelDay).toMatchObject({
        n: 1,
        today: "2026-11-30",
      });
    });

    it("is null when the trip is not under way", async () => {
      setClockForTests(new Date("2026-12-20T12:00:00Z"));

      const detail = await request(app).get(`/api/v1/trips/${tripId}`).set("Cookie", cookie);

      expect(detail.body.trip.travelDay).toBeNull();
    });
  });

  describe("the re-cut of a trip before the cutover", () => {
    beforeEach(async () => {
      await prisma.dayRuleSpan.create({
        data: { userId, kind: "cutover", fromAt: new Date("2026-11-30T00:00:00Z") },
      });
      tripId = await makeTrip("2026-11-10", "2026-11-11");
      // Two days in San Juan: under the legacy cut they are Berlin days.
      await prPoints("2026-11-09T12:00:00Z", 72);
      await project(); // nothing is dirty yet: the points were stored without the ingest hook
    });

    it("a dry run writes nothing, and names the Dawarich rows that stay UTC", async () => {
      await prisma.countryDay.create({
        data: {
          userId,
          date: new Date("2026-11-10T00:00:00Z"),
          countryCode: "PR",
          source: "dawarich",
          pointCount: 5,
          spanKm: 1,
        },
      });
      const spansBefore = await spans();
      const dirtyBefore = await dirtyCount();

      const res = await recut({ dryRun: true });

      expect(res.status).toBe(200);
      expect(res.body.changed).toBeGreaterThan(0);
      expect(res.body.dawarichUtcRows).toBe(1);
      const first = res.body.dates.find((d: { date: string }) => d.date === "2026-11-10");
      expect(first.oldWindows[0].rule).toBe("legacy");
      expect(first.newWindows[0]).toMatchObject({ zone: PR, rule: "local" });
      expect(await spans()).toEqual(spansBefore);
      expect(await dirtyCount()).toBe(dirtyBefore);
    });

    it("a preview the data has moved on from is refused as stale; the right one applies and undoes", async () => {
      const preview = (await recut({ dryRun: true })).body;
      const before = await spans();

      const stale = await recut({ dryRun: false, fingerprint: "0".repeat(32) });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe("RECUT_STALE");
      expect(await spans()).toEqual(before);

      const applied = await recut({ dryRun: false, fingerprint: preview.fingerprint });
      expect(applied.status).toBe(202);
      expect(await spans()).toEqual([
        ...before,
        expect.objectContaining({ kind: "recut", tripId }),
      ]);
      expect(await dirtyCount()).toBeGreaterThan(0);

      const undone = await request(app)
        .delete(`/api/v1/trips/${tripId}/day-rule/recut`)
        .set("Cookie", cookie);
      expect(undone.status).toBe(200);
      expect(undone.body).toEqual({ removed: 1 });
      expect(await spans()).toEqual(before);
    });

    it("apply then undo restores the country days the trip held before", async () => {
      await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
      await prisma.$executeRaw`
        INSERT INTO travtrack_dirty_days (user_id, day, version, done)
        SELECT ${userId}, d::date, 1, 0 FROM generate_series('2026-11-08'::date, '2026-11-13'::date, '1 day') d`;
      await project();
      const pre = await countryDays();
      expect(pre.length).toBeGreaterThan(0);
      expect(pre.every((r) => r[1] === "utc")).toBe(true);

      const { fingerprint } = (await recut({ dryRun: true })).body;
      expect((await recut({ dryRun: false, fingerprint })).status).toBe(202);
      await project();
      const during = await countryDays();
      expect(during.some((r) => r[1] === "local")).toBe(true);

      await request(app).delete(`/api/v1/trips/${tripId}/day-rule/recut`).set("Cookie", cookie);
      await project();

      expect(await countryDays()).toEqual(pre);
    });

    it("an empty diff answers 200 {changed: 0} and writes no row", async () => {
      // The phone never left home: the travel-local days equal the home days.
      await wipeTravTrack([userId]);
      await prPoints("2026-11-09T12:00:00Z", 72, "Europe/Berlin");
      const { fingerprint } = (await recut({ dryRun: true })).body;
      const before = await spans();

      const res = await recut({ dryRun: false, fingerprint });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ changed: 0 });
      expect(await spans()).toEqual(before);
    });

    it("belongs to the trip's owner: another account meets a 404 and changes nothing", async () => {
      const before = await spans();

      const res = await recut({ dryRun: true }, otherCookie);

      expect(res.status).toBe(404);
      expect(res.body.code).toBe("TRIP_NOT_FOUND");
      const undo = await request(app)
        .delete(`/api/v1/trips/${tripId}/day-rule/recut`)
        .set("Cookie", otherCookie);
      expect(undo.status).toBe(404);
      expect(await spans()).toEqual(before);
    });

    it("the trip answers dayRule: offered before the cutover, undo only once applied", async () => {
      const read = async () =>
        (await request(app).get(`/api/v1/trips/${tripId}`).set("Cookie", cookie)).body.trip.dayRule;
      expect(await read()).toEqual({ recut: false, startsBeforeCutover: true });

      const { fingerprint } = (await recut({ dryRun: true })).body;
      await recut({ dryRun: false, fingerprint });

      expect(await read()).toEqual({ recut: true, startsBeforeCutover: true });
      const later = await makeTrip("2026-12-10", "2026-12-12");
      const res = await request(app).get(`/api/v1/trips/${later}`).set("Cookie", cookie);
      expect(res.body.trip.dayRule).toEqual({ recut: false, startsBeforeCutover: false });
    });

    it("is not offered for a trip already counted in travel days", async () => {
      const later = await makeTrip("2026-12-10", "2026-12-12");

      const res = await recut({ dryRun: true }, cookie, later);

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("RECUT_NOT_APPLICABLE");
    });
  });
});
