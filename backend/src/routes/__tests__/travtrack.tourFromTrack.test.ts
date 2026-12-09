import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { travTrackSwitches } from "../../services/travtrack/__tests__/switches";
import { makeUser, storePoint, wipeTravTrack } from "../../services/travtrack/__tests__/fixtures";
import { generateToken } from "../../utils/jwt";

/**
 * "Tour aus Track" (spec 2026-12-03-tour-from-track): a ride from home and
 * back, pre-filled from the recording, written as one tour with its stops as
 * stations, the minute-exact span and the vehicle as the mode of the span.
 */

const PREFIX = "travtrack-tourfromtrack-";
const MIN = 60_000;
const DAY_START = Date.parse("2026-10-11T22:00:00Z"); // 12 Oct 00:00 in Berlin
const T0 = DAY_START + 8 * 60 * MIN; // 08:00 Berlin
const HOME = { lat: 48.0, lon: 7.8 };

describe("TravTrack — tour from the recorded track", () => {
  const switches = travTrackSwitches();
  let userId: string;
  let cookie: string;

  const suggest = (query: object) =>
    request(app)
      .get("/api/v1/travtrack/tour-from-track/suggest")
      .query(query)
      .set("Cookie", cookie);
  const create = (body: object) =>
    request(app).post("/api/v1/travtrack/tour-from-track").set("Cookie", cookie).send(body);

  const settings = (withHome: boolean) => ({
    display: { timezone: "Europe/Berlin" },
    ...(withHome
      ? {
          homePeriods: [
            {
              fromDate: "2020-01-01",
              toDate: null,
              residence: { name: "Zuhause", ...HOME },
              residenceConfirmed: true,
              airports: [{ code: "FRA", primary: true }],
            },
          ],
        }
      : {}),
  });

  // The station-name lookup reaches for the public geocoder; with no network answer it waited its
  // full 8 s deadline per request and the two takeover tests blew the 15 s test timeout. An
  // unreachable geocoder is the case the suite means.
  let fetchSpy: jest.SpyInstance;

  beforeAll(async () => {
    fetchSpy = jest.spyOn(global, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    userId = await makeUser(`${PREFIX}a`);
    cookie = `auth_token=${generateToken(userId)}`;
  });

  beforeEach(async () => {
    await switches.set({ beta: true, config: true });
    await wipeTravTrack([userId]);
    await prisma.travTrackLegMode.deleteMany({ where: { userId } });
    await prisma.tripRoute.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
    await prisma.userSettings.deleteMany({ where: { userId } });
    await prisma.userSettings.create({
      data: { userId, enabledDomains: ["flight", "tour"], data: settings(true) },
    });
    // At home 07:00–08:00, ride north 08:00–08:40, an hour at the lake, ride back, home from 10:25.
    for (let m = -60; m < 0; m += 5) {
      await storePoint(userId, { t: T0 + m * MIN, ...HOME, motion: "stationary" });
    }
    for (let m = 0; m <= 40; m++) {
      await storePoint(userId, {
        t: T0 + m * MIN,
        lat: HOME.lat + m * 0.004,
        lon: 7.8,
        accuracyM: 10,
      });
    }
    for (let m = 45; m <= 95; m += 5) {
      await storePoint(userId, { t: T0 + m * MIN, lat: 48.16, lon: 7.8, motion: "stationary" });
    }
    for (let m = 100; m <= 140; m++) {
      await storePoint(userId, {
        t: T0 + m * MIN,
        lat: 48.16 - (m - 100) * 0.004,
        lon: 7.8,
        accuracyM: 10,
      });
    }
    for (let m = 145; m <= 200; m += 5) {
      await storePoint(userId, { t: T0 + m * MIN, ...HOME, motion: "stationary" });
    }
    await prisma.place.create({ data: { userId, name: "Titisee", lat: 48.1601, lon: 7.8001 } });
  });

  afterAll(async () => {
    fetchSpy.mockRestore();
    await switches.restore();
    await wipeTravTrack([userId]);
    await prisma.travTrackLegMode.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("pre-fills the ride from leaving home to coming back, motorcycle preselected", async () => {
    const res = await suggest({ day: "2026-10-12" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      zone: "Europe/Berlin",
      source: "home",
      home: true,
      privacyCut: false,
      vehicleHint: "motorcycle",
      kind: "tour",
    });
    expect(res.body.outings).toHaveLength(1);
    // The last fix within 1.5 km of home before leaving, the first one back.
    expect(res.body.span.fromMs).toBeGreaterThanOrEqual(T0);
    expect(res.body.span.fromMs).toBeLessThanOrEqual(T0 + 3 * MIN);
    expect(res.body.span.untilMs).toBeGreaterThanOrEqual(T0 + 137 * MIN);
    expect(res.body.span.untilMs).toBeLessThanOrEqual(T0 + 145 * MIN);
  });

  it("'bis nach Hause' reads the end from a set start; no home is said as itself", async () => {
    const res = await suggest({ fromMs: T0 + 50 * MIN, toHome: "1" });
    expect(res.status).toBe(200);
    expect(res.body.span.fromMs).toBe(T0 + 50 * MIN);
    // Started at the lake, not at home: nothing preselected.
    expect(res.body.vehicleHint).toBeNull();

    await prisma.userSettings.update({ where: { userId }, data: { data: settings(false) } });
    const none = await suggest({ fromMs: T0 + 50 * MIN, toHome: "1" });
    expect(none.status).toBe(422);
    expect(none.body).toMatchObject({ code: "TRAVTRACK_TOUR_SUGGEST_FAILED", reason: "noHome" });
  });

  it("creates a tour with the minute-exact span, its stops as stations, and no visit", async () => {
    const span = { fromMs: T0 + 1 * MIN, untilMs: T0 + 140 * MIN };
    const res = await create({ ...span, name: "Schwarzwaldrunde", vehicle: "motorcycle" });
    expect(res.status).toBe(201);
    expect(res.body.kind).toBe("tour");
    expect(res.body.route).toMatchObject({
      kind: "tour",
      vehicle: "motorcycle",
      trackSpanMs: span,
      date: "2026-10-12",
      startTime: "08:01",
    });
    const stops = await prisma.tripStop.findMany({
      where: { routeId: res.body.route.id },
      orderBy: { routeOrderIdx: "asc" },
      select: { title: true, placeId: true, tripId: true },
    });
    expect(stops.length).toBeGreaterThanOrEqual(3);
    expect(stops.some((s) => s.title === "Titisee" && s.placeId !== null)).toBe(true);
    // A station of the tour, never a separate visit.
    expect(await prisma.placeVisit.count({ where: { userId } })).toBe(0);
    const legs = await prisma.tripRouteLeg.findMany({ where: { routeId: res.body.route.id } });
    expect(legs.length).toBe(stops.length - 1);
    expect(legs.every((l) => l.source === "recorded" && l.mode === "road")).toBe(true);
  });

  it("sets the vehicle as the leg mode of the span, in one correction", async () => {
    const span = { fromMs: T0 + 1 * MIN, untilMs: T0 + 140 * MIN };
    expect((await create({ ...span, name: "Runde", vehicle: "motorcycle" })).status).toBe(201);
    const rows = await prisma.travTrackLegMode.findMany({ where: { userId } });
    expect(rows.map((r) => [Number(r.fromMs), Number(r.untilMs), r.mode])).toEqual([
      [span.fromMs, span.untilMs, "motorcycle"],
    ]);
    const day = await request(app)
      .get("/api/v1/travtrack/day")
      .query({ date: "2026-10-12" })
      .set("Cookie", cookie)
      .expect(200);
    const moving = (day.body.legs as { fromMs: number; mode: string; modeSource: string }[]).filter(
      (l) => l.fromMs >= T0 + MIN && l.fromMs < T0 + 140 * MIN
    );
    expect(moving.length).toBeGreaterThan(0);
    expect(moving.every((l) => l.mode === "motorcycle" && l.modeSource === "manual")).toBe(true);
  });

  it("refuses a span a roadtrip takeover already holds, and the same ride twice", async () => {
    const taken = await request(app)
      .post("/api/v1/roadtrips")
      .set("Cookie", cookie)
      .send({ name: "Schon da", trackSpan: { fromDay: "2026-10-12", toDay: "2026-10-12" } })
      .expect(201);
    const span = { fromMs: T0 + 1 * MIN, untilMs: T0 + 140 * MIN };
    const res = await create({ ...span, name: "Runde", vehicle: "car" });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "TOUR_FROM_TRACK_OVERLAP",
      routeId: taken.body.roadtrip.id,
      kind: "roadtrip",
    });
    expect(await prisma.travTrackLegMode.count({ where: { userId } })).toBe(0);

    await prisma.tripRoute.deleteMany({ where: { userId } });
    expect((await create({ ...span, name: "Runde", vehicle: "car" })).status).toBe(201);
    const again = await create({
      fromMs: T0 + 30 * MIN,
      untilMs: T0 + 120 * MIN,
      name: "Nochmal",
      vehicle: "car",
    });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("TOUR_FROM_TRACK_OVERLAP");
  });

  it("refuses a day takeover over a ride a tour already holds; two day takeovers stay allowed", async () => {
    const span = { fromMs: T0 + 1 * MIN, untilMs: T0 + 140 * MIN };
    const tour = await create({ ...span, name: "Runde", vehicle: "motorcycle" });
    expect(tour.status).toBe(201);
    const takeover = () =>
      request(app)
        .post("/api/v1/roadtrips")
        .set("Cookie", cookie)
        .send({ name: "Doppelt", trackSpan: { fromDay: "2026-10-12", toDay: "2026-10-12" } });
    const res = await takeover();
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "TOUR_FROM_TRACK_OVERLAP",
      routeId: tour.body.route.id,
    });

    await prisma.tripRoute.deleteMany({ where: { userId } });
    expect((await takeover()).status).toBe(201);
    expect((await takeover()).status).toBe(201);
  });

  it("a span across a night becomes a roadtrip", async () => {
    const next = DAY_START + 24 * 60 * MIN + 9 * 60 * MIN; // 13 Oct 09:00 Berlin
    for (let m = 0; m <= 30; m++) {
      await storePoint(userId, {
        t: next + m * MIN,
        lat: HOME.lat - m * 0.004,
        lon: 7.8,
        accuracyM: 10,
      });
    }
    const res = await create({
      fromMs: T0 + 50 * MIN,
      untilMs: next + 30 * MIN,
      name: "Zwei Tage",
      vehicle: "bicycle",
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ kind: "roadtrip", legMode: "cycle" });
    expect(res.body.route).toMatchObject({
      kind: "roadtrip",
      mode: "bike",
      trackSpan: { fromDay: "2026-10-12", toDay: "2026-10-13" },
    });
  });

  it("a tour from the track reads as recorded: the recorded distance and climb, not the legs and open data", async () => {
    const span = { fromMs: T0 + 1 * MIN, untilMs: T0 + 140 * MIN };
    // 300 m at the start, up 400 m to the lake, and back down.
    for (const p of await prisma.travTrackPoint.findMany({ where: { userId } })) {
      const m = (p.t.getTime() - T0) / MIN;
      const altitudeM = m <= 40 ? 300 + m * 10 : m >= 100 ? 700 - (m - 100) * 10 : 700;
      await prisma.travTrackPoint.update({ where: { id: p.id }, data: { altitudeM } });
    }
    const made = await create({ ...span, name: "Runde", vehicle: "motorcycle" });
    expect(made.status).toBe(201);
    const routeId = made.body.route.id as string;
    const tracks = await prisma.tripRouteTrack.findMany({ where: { routeId } });
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({ source: "travtrack", timesKnown: true });
    expect(tracks[0].startedAt.getTime()).toBeGreaterThanOrEqual(span.fromMs);
    expect(tracks[0].endedAt.getTime()).toBeLessThanOrEqual(span.untilMs);

    const list = await request(app).get("/api/v1/tours").set("Cookie", cookie).expect(200);
    const tour = (list.body.tours as Record<string, unknown>[]).find((t) => t.id === routeId)!;
    expect(tour.distanceSource).toBe("track");
    // Out and back, 0.16 degrees of latitude each way: about 17.8 km a way.
    expect(tour.distanceKm as number).toBeGreaterThan(33);
    expect(tour.distanceKm as number).toBeLessThan(38);
    // 400 m up, 400 m down, measured on the recorded heights.
    expect(tour.ascentM as number).toBeGreaterThan(350);
    expect(tour.ascentM as number).toBeLessThan(450);
    expect(tour.trackCount).toBe(1);
    expect(tracks[0].descentM).toBeGreaterThan(350);
  });

  it("deleting a tour from the track takes its track row with it, and the span can be taken again", async () => {
    const span = { fromMs: T0 + 1 * MIN, untilMs: T0 + 140 * MIN };
    const made = await create({ ...span, name: "Runde", vehicle: "motorcycle" });
    const routeId = made.body.route.id as string;
    await request(app).delete(`/api/v1/tours/${routeId}`).set("Cookie", cookie).expect(204);
    expect(await prisma.tripRouteTrack.count({ where: { routeId } })).toBe(0);
    // The "undo" of a delete is taking the ride again: the span is free and reads as recorded.
    const again = await create({ ...span, name: "Runde", vehicle: "motorcycle" });
    expect(again.status).toBe(201);
    expect(await prisma.tripRouteTrack.count({ where: { routeId: again.body.route.id } })).toBe(1);
  });

  it("a roadtrip across a night also carries its recorded track", async () => {
    const next = DAY_START + 24 * 60 * MIN + 9 * 60 * MIN;
    for (let m = 0; m <= 30; m++) {
      await storePoint(userId, { t: next + m * MIN, lat: HOME.lat - m * 0.004, lon: 7.8 });
    }
    const res = await create({
      fromMs: T0 + 50 * MIN,
      untilMs: next + 30 * MIN,
      name: "Zwei Tage",
      vehicle: "car",
    });
    expect(res.status).toBe(201);
    const tracks = await prisma.tripRouteTrack.findMany({ where: { routeId: res.body.route.id } });
    expect(tracks).toHaveLength(1);
    expect(tracks[0].source).toBe("travtrack");
  });

  it("an outing that leaves home and does not return the same day is a roadtrip from the leave", async () => {
    // Day 2 (13 Oct): the ride from home leaves at 10:00 and is still away at midnight.
    const day2 = DAY_START + 24 * 60 * MIN;
    await prisma.travTrackPoint.deleteMany({ where: { userId } });
    for (let m = -30; m < 0; m += 5) {
      await storePoint(userId, {
        t: day2 + 10 * 60 * MIN + m * MIN,
        ...HOME,
        motion: "stationary",
      });
    }
    for (let m = 0; m <= 60; m++) {
      await storePoint(userId, {
        t: day2 + 10 * 60 * MIN + m * MIN,
        lat: HOME.lat + m * 0.004,
        lon: 7.8,
        accuracyM: 10,
      });
    }
    for (let m = 70; m <= 600; m += 10) {
      await storePoint(userId, {
        t: day2 + 11 * 60 * MIN + m * MIN,
        lat: 48.24,
        lon: 7.8,
        motion: "stationary",
      });
    }
    const open = await suggest({ day: "2026-10-13", aroundMs: day2 + 10 * 60 * MIN });
    expect(open.status).toBe(200);
    expect(open.body).toMatchObject({
      source: "home",
      kind: "roadtrip",
      vehicleHint: "motorcycle",
      openEnded: true,
    });
    // The last fix within 1.5 km of home before leaving, not the 11:53-style standstill later on.
    expect(open.body.span.fromMs).toBeGreaterThanOrEqual(day2 + 10 * 60 * MIN);
    expect(open.body.span.fromMs).toBeLessThanOrEqual(day2 + 10 * 60 * MIN + 4 * MIN);
    expect(open.body.span.untilMs).toBe(day2 + 24 * 60 * MIN);
    const leaveMs = open.body.span.fromMs as number;

    // Back home on day 3 at 08:00: the span ends there and is no longer open.
    const day3 = day2 + 24 * 60 * MIN;
    for (let m = 0; m <= 60; m++) {
      await storePoint(userId, {
        t: day3 + 8 * 60 * MIN + m * MIN,
        lat: 48.24 - m * 0.004,
        lon: 7.8,
        accuracyM: 10,
      });
    }
    await storePoint(userId, { t: day3 + 9 * 60 * MIN + 10 * MIN, ...HOME, motion: "stationary" });
    const closed = await suggest({ day: "2026-10-13", aroundMs: day2 + 10 * 60 * MIN });
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({ source: "home", kind: "roadtrip", openEnded: false });
    expect(closed.body.span.fromMs).toBe(leaveMs);
    expect(closed.body.span.untilMs).toBeGreaterThanOrEqual(day3 + 8 * 60 * MIN + 55 * MIN);
    expect(closed.body.span.untilMs).toBeLessThanOrEqual(day3 + 9 * 60 * MIN + 10 * MIN);
  });

  it("a same-day outing keeps its span, kind and a closed end", async () => {
    const res = await suggest({ day: "2026-10-12", aroundMs: T0 + 50 * MIN });
    expect(res.body).toMatchObject({ source: "home", kind: "tour", openEnded: false });
  });

  it("refuses an unknown vehicle and a backwards span at the boundary", async () => {
    expect(
      (await create({ fromMs: T0, untilMs: T0 + MIN, name: "x", vehicle: "spaceship" })).status
    ).toBe(400);
    expect(
      (await create({ fromMs: T0 + MIN, untilMs: T0, name: "x", vehicle: "car" })).status
    ).toBe(400);
  });
});
