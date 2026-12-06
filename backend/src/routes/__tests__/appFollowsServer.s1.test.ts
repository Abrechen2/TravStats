import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";
import { setClockForTests } from "../../shared/time/clock";
import { loadTripDistance } from "../../services/trip/tripDistance";
import { makeUser } from "../../services/travtrack/__tests__/fixtures";

/**
 * The Companion follows the server (spec 2026-12-06-app-follows-server, S1): every value the app
 * used to derive reaches it from here. The clock is pinned around local midnight in the zone the
 * device names (`X-Client-Zone`), so a day or countdown that read the host's or the server's UTC
 * date would be a day off.
 */

const PREFIX = "app-follows-server-s1-";
const KIRITIMATI = "Pacific/Kiritimati"; // UTC+14, the first calendar day on earth
const day = (date: string) => new Date(`${date}T00:00:00Z`);

describe("app follows server, S1", () => {
  let userId: string;
  let cookie: string;

  const get = (path: string, zone: string | null = KIRITIMATI) => {
    const r = request(app).get(path).set("Cookie", cookie);
    return zone ? r.set("X-Client-Zone", zone) : r;
  };

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
    cookie = `auth_token=${generateToken(userId)}`;
    await prisma.userSettings.create({
      data: { userId, enabledDomains: ["flight", "cruise", "lodging"], data: {} },
    });
  });

  beforeEach(async () => {
    await prisma.trip.deleteMany({ where: { userId } });
    await prisma.flight.deleteMany({ where: { userId } });
    await prisma.lodging.deleteMany({ where: { userId } });
    await prisma.cruise.deleteMany({ where: { userId } });
    await prisma.tripRoute.deleteMany({ where: { userId } });
  });

  afterEach(() => setClockForTests(null));

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  describe("GET /trips", () => {
    it("carries daysUntil on the traveller's calendar: 23:59 and 00:01 on the device's wall differ by one", async () => {
      await prisma.trip.create({
        data: {
          userId,
          name: "Zukunft",
          status: "planned",
          startDate: day("2026-12-10"),
          endDate: day("2026-12-12"),
          startDay: day("2026-12-10"),
          endDay: day("2026-12-12"),
        },
      });
      // 2026-12-08 23:59 and 2026-12-09 00:01 in Kiritimati (UTC+14).
      setClockForTests(new Date("2026-12-08T09:59:00Z"));
      const before = await get("/api/v1/trips");
      setClockForTests(new Date("2026-12-08T10:01:00Z"));
      const after = await get("/api/v1/trips");

      expect(before.body.today).toEqual({ date: "2026-12-08", zone: KIRITIMATI });
      expect(before.body.trips[0].daysUntil).toBe(2);
      expect(after.body.today).toEqual({ date: "2026-12-09", zone: KIRITIMATI });
      expect(after.body.trips[0].daysUntil).toBe(1);
    });

    it("daysUntil is null once the trip has started (not 0, not negative)", async () => {
      await prisma.trip.create({
        data: {
          userId,
          name: "Läuft",
          startDate: day("2026-12-01"),
          endDate: day("2026-12-12"),
          startDay: day("2026-12-01"),
          endDay: day("2026-12-12"),
        },
      });
      setClockForTests(new Date("2026-12-05T12:00:00Z"));
      const res = await get("/api/v1/trips");
      expect(res.body.trips[0].daysUntil).toBeNull();
    });

    it("the slim nested flights[] carry times in the airport's clock", async () => {
      const trip = await prisma.trip.create({ data: { userId, name: "Mit Flug" } });
      await prisma.flight.create({
        data: {
          userId,
          tripId: trip.id,
          depIata: "MUC",
          arrIata: "JFK",
          depLat: 48.35,
          depLon: 11.78,
          arrLat: 40.64,
          arrLon: -73.78,
          departureTime: new Date("2026-01-01T10:00:00Z"),
          arrivalTime: new Date("2026-01-01T19:00:00Z"),
          depTimeSemantics: "UTC",
          arrTimeSemantics: "UTC",
          depTimezone: "Europe/Berlin",
          arrTimezone: "America/New_York",
          status: "flown",
        },
      });
      const res = await get("/api/v1/trips");
      const f = res.body.trips[0].flights[0];
      expect(f.times.departure).toMatchObject({
        zone: "Europe/Berlin",
        local: "2026-01-01T11:00:00",
      });
      expect(f.times.arrival).toMatchObject({
        zone: "America/New_York",
        local: "2026-01-01T14:00:00",
      });
    });

    it("every row carries totalDistanceKm equal to the detail's, null where nothing was measured", async () => {
      const withKm = await prisma.trip.create({ data: { userId, name: "Mit Flug" } });
      const empty = await prisma.trip.create({ data: { userId, name: "Leer" } });
      await prisma.flight.create({
        data: {
          userId,
          tripId: withKm.id,
          depIata: "MUC",
          arrIata: "JFK",
          depLat: 48.35,
          depLon: 11.78,
          arrLat: 40.64,
          arrLon: -73.78,
          departureTime: new Date("2026-01-01T10:00:00Z"),
          arrivalTime: new Date("2026-01-01T19:00:00Z"),
          status: "flown",
        },
      });
      const list = await get("/api/v1/trips");
      const byId = new Map<string, { totalDistanceKm: number | null }>(
        list.body.trips.map((t: { id: string; totalDistanceKm: number | null }) => [t.id, t])
      );
      const expected = (await loadTripDistance(userId, withKm.id)).totalDistanceKm;
      expect(expected).toBeGreaterThan(6000);
      expect(byId.get(withKm.id)?.totalDistanceKm).toBe(expected);
      expect(byId.get(empty.id)?.totalDistanceKm).toBeNull();
    });
  });

  describe("GET /trips/stats and the trip tally", () => {
    it("counts, sums, averages and names the longest; abstains with nothing to measure", async () => {
      const empty = await get("/api/v1/trips/stats");
      expect(empty.body).toEqual({
        count: 0,
        undated: 0,
        totalDays: null,
        averageDays: null,
        longest: null,
      });
      const span = (name: string, from: string, to: string, status = "completed") =>
        prisma.trip.create({
          data: {
            userId,
            name,
            status,
            startDay: day(from),
            endDay: day(to),
            startDate: day(from),
            endDate: day(to),
          },
        });
      await span("Kurz", "2025-03-01", "2025-03-03");
      const long = await span("Lang", "2026-05-01", "2026-05-10");
      await span("Abgesagt", "2026-06-01", "2026-06-30", "cancelled");
      await prisma.trip.create({ data: { userId, name: "Ohne Datum" } });

      const all = await get("/api/v1/trips/stats");
      expect(all.status).toBe(200);
      expect(all.body).toEqual({
        count: 2,
        undated: 1,
        totalDays: 13,
        averageDays: 6.5,
        longest: { id: long.id, name: "Lang", days: 10 },
      });
      const y2026 = await get("/api/v1/trips/stats?year=2026");
      expect(y2026.body).toMatchObject({ count: 1, totalDays: 10, averageDays: 10 });
      expect((await get("/api/v1/trips/stats?year=abc")).status).toBe(400);
    });

    it("GET /trips/:id carries the distinct airports, ports and coach stops of the trip", async () => {
      const trip = await prisma.trip.create({ data: { userId, name: "Tally" } });
      const flight = (dep: string, arr: string) =>
        prisma.flight.create({
          data: {
            userId,
            tripId: trip.id,
            depIata: dep,
            arrIata: arr,
            depLat: 1,
            depLon: 1,
            arrLat: 2,
            arrLon: 2,
            departureTime: new Date("2026-01-01T10:00:00Z"),
            arrivalTime: new Date("2026-01-01T12:00:00Z"),
            status: "flown",
          },
        });
      await flight("MUC", "JFK");
      await flight("JFK", "MUC"); // the same two airports again
      await flight("LHR", "MUC").then((f) =>
        prisma.flight.update({ where: { id: f.id }, data: { status: "scheduled" } })
      );
      const res = await get(`/api/v1/trips/${trip.id}`);
      expect(res.status).toBe(200);
      expect(res.body.trip.tally).toEqual({ airports: 2, ports: 0, busStops: 0 });

      // A finished cruise with only its departure and arrival port still touched two ports.
      const stamp = Date.now();
      const [a, b] = await Promise.all(
        ["A", "B"].map((n) =>
          prisma.port.create({
            data: { name: `${n} ${stamp}`, lat: 1, lon: 1, isUserAdded: true },
          })
        )
      );
      await prisma.cruise.create({
        data: {
          userId,
          tripId: trip.id,
          status: "completed",
          startDate: day("2024-05-01"),
          endDate: day("2024-05-05"),
          departurePortId: a.id,
          arrivalPortId: b.id,
        },
      });
      const again = await get(`/api/v1/trips/${trip.id}`);
      expect(again.body.trip.tally.ports).toBe(2);
    });
  });

  describe("GET /flights/next and the flight list", () => {
    const flight = (depIso: string, arrIso: string, extra: Record<string, unknown> = {}) =>
      prisma.flight.create({
        data: {
          userId,
          depIata: "MUC",
          arrIata: "JFK",
          depLat: 48.35,
          depLon: 11.78,
          arrLat: 40.64,
          arrLon: -73.78,
          departureTime: new Date(depIso),
          arrivalTime: new Date(arrIso),
          status: "scheduled",
          ...extra,
        },
      });

    it("next flight: phase boarding inside 45 min, daysUntil on the departure airport's day", async () => {
      // LEGACY-free: a real-instant flight 30 min after the pinned clock.
      await flight("2026-12-10T10:30:00Z", "2026-12-10T19:30:00Z", {
        depTimeSemantics: "UTC",
        arrTimeSemantics: "UTC",
        depTimezone: "Europe/Berlin",
        arrTimezone: "America/New_York",
      });
      setClockForTests(new Date("2026-12-10T10:00:00Z"));
      const res = await get("/api/v1/flights/next", "Europe/Berlin");
      expect(res.status).toBe(200);
      expect(res.body.flight.phase).toBe("boarding");
      expect(res.body.flight.daysUntil).toBe(0);
      expect(res.body.today).toEqual({ date: "2026-12-10", zone: "Europe/Berlin" });
    });

    it("the list says airborne while a flight is in the air and landed after", async () => {
      const f = await flight("2026-12-10T10:00:00Z", "2026-12-10T19:00:00Z", {
        status: "scheduled",
        depTimeSemantics: "UTC",
        arrTimeSemantics: "UTC",
        depTimezone: "Europe/Berlin",
        arrTimezone: "America/New_York",
      });
      const phaseAt = async (iso: string) => {
        setClockForTests(new Date(iso));
        const res = await get("/api/v1/flights");
        return res.body.flights.find((x: { id: string }) => x.id === f.id).phase;
      };
      expect(await phaseAt("2026-12-10T09:00:00Z")).toBe("scheduled");
      expect(await phaseAt("2026-12-10T12:00:00Z")).toBe("airborne");
      expect(await phaseAt("2026-12-10T19:00:00Z")).toBe("landed");
      const detail = await get(`/api/v1/flights/${f.id}`);
      expect(detail.body.phase).toBe("landed");
    });

    it("a date-only flight has no phase (null, not scheduled)", async () => {
      const f = await flight("2026-12-10T12:00:00Z", "2026-12-10T12:00:00Z", {
        depTimeSemantics: "DATE_ONLY",
        arrTimeSemantics: "DATE_ONLY",
      });
      setClockForTests(new Date("2026-12-10T13:00:00Z"));
      const res = await get(`/api/v1/flights/${f.id}`);
      expect(res.body.phase).toBeNull();
    });
  });

  describe("stays and cruises under way", () => {
    it("a stay carries travelDay and night on the traveller's day, and none on the check-out day's night", async () => {
      const lodging = await prisma.lodging.create({ data: { userId, name: "Hotel Sonne" } });
      await prisma.lodgingStay.create({
        data: {
          userId,
          lodgingId: lodging.id,
          checkIn: day("2026-12-10"),
          checkOut: day("2026-12-13"),
          checkInDate: day("2026-12-10"),
          checkOutDate: day("2026-12-13"),
          status: "booked",
        },
      });
      // 2026-12-11 00:01 in Kiritimati is still 2026-12-10 10:01 in UTC.
      setClockForTests(new Date("2026-12-10T10:01:00Z"));
      const res = await get("/api/v1/lodging");
      const stay = res.body.data[0].stays[0];
      expect(stay.travelDay).toEqual({ n: 2, m: 4, today: "2026-12-11", zone: KIRITIMATI });
      expect(stay.night).toEqual({ n: 2, m: 3 });
      expect(stay.daysUntil).toBeNull();

      setClockForTests(new Date("2026-12-12T10:01:00Z")); // 12-13 in Kiritimati: check-out day
      const out = await get("/api/v1/lodging/stays");
      expect(out.body.data[0].travelDay).toMatchObject({ n: 4, m: 4 });
      expect(out.body.data[0].night).toBeNull();
    });

    it("a cruise carries travelDay and daysUntil", async () => {
      await prisma.cruise.create({
        data: {
          userId,
          startDate: day("2026-12-20"),
          endDate: day("2026-12-27"),
          startDay: day("2026-12-20"),
          endDay: day("2026-12-27"),
          status: "booked",
        },
      });
      setClockForTests(new Date("2026-12-18T12:00:00Z"));
      const res = await get("/api/v1/cruises");
      expect(res.body.data[0].travelDay).toBeNull();
      expect(res.body.data[0].daysUntil).toBe(1);
      expect(res.body.today).toMatchObject({ date: "2026-12-19" });
      setClockForTests(new Date("2026-12-21T01:00:00Z"));
      const under = await get("/api/v1/cruises");
      expect(under.body.data[0].travelDay).toMatchObject({ n: 2, m: 8 });
      expect(under.body.data[0].daysUntil).toBeNull();
    });
  });

  describe("photos", () => {
    it("a trip photo carries times.takenAt on the clock of its coordinates", async () => {
      const trip = await prisma.trip.create({ data: { userId, name: "Tokio" } });
      await prisma.tripPhoto.create({
        data: {
          tripId: trip.id,
          filename: "a.jpg",
          mimetype: "image/jpeg",
          sizeBytes: 1,
          takenAt: new Date("2026-06-01T03:30:00Z"),
          lat: 35.68,
          lon: 139.69,
        },
      });
      await prisma.tripPhoto.create({
        data: {
          tripId: trip.id,
          filename: "b.jpg",
          mimetype: "image/jpeg",
          sizeBytes: 1,
          sortIdx: 1,
        },
      });
      const res = await get(`/api/v1/trips/${trip.id}`);
      const [placed, bare] = res.body.trip.photos;
      expect(placed.times.takenAt).toMatchObject({
        zone: "Asia/Tokyo",
        local: "2026-06-01T12:30:00",
      });
      expect(bare.times.takenAt).toBeNull();
    });
  });

  describe("GET /stats/cruise?year= poster figures", () => {
    it("names the most-called port and the ship with the most days aboard, null with no sailing", async () => {
      expect((await get("/api/v1/stats/cruise?year=2024")).body).toMatchObject({
        topPort: null,
        topShip: null,
      });
      const stamp = Date.now();
      const [kiel, oslo] = await Promise.all(
        [
          { name: `Kiel ${stamp}`, city: "Kiel", lat: 54.3, lon: 10.1 },
          { name: `Oslo ${stamp}`, city: "Oslo", lat: 59.9, lon: 10.7 },
        ].map((data) => prisma.port.create({ data: { ...data, isUserAdded: true } }))
      );
      const ship = await prisma.ship.create({
        data: { name: `Poster ${stamp}`, cruiseLine: "Test", isUserAdded: true },
      });
      const sail = (from: string, to: string, ports: number[]) =>
        prisma.cruise.create({
          data: {
            userId,
            shipId: ship.id,
            status: "completed",
            startDate: day(from),
            endDate: day(to),
            startDay: day(from),
            endDay: day(to),
            stops: {
              create: ports.map((portId, i) => ({ portId, dayNumber: i + 1, date: day(from) })),
            },
          },
        });
      await sail("2024-05-01", "2024-05-07", [kiel.id, oslo.id, kiel.id]);
      await sail("2024-08-01", "2024-08-03", [kiel.id]);
      await sail("2023-08-01", "2023-08-03", [oslo.id]); // another year: out of scope
      const res = await get("/api/v1/stats/cruise?year=2024");
      expect(res.status).toBe(200);
      expect(res.body.topPort).toEqual({ name: "Kiel", calls: 3 });
      expect(res.body.topShip).toEqual({ name: `Poster ${stamp}`, days: 10 });
    });
  });

  describe("roadtrips and workouts", () => {
    const route = (kind: "roadtrip" | "tour") =>
      prisma.tripRoute.create({ data: { userId, name: `${kind}-s1`, mode: "road", kind } });

    it("a roadtrip row carries travelDay and daysUntil from the span its stations cover", async () => {
      const r = await route("roadtrip");
      await Promise.all(
        [
          ["2026-12-10", "2026-12-12"],
          ["2026-12-12", "2026-12-14"],
        ].map(([from, to], i) =>
          prisma.tripStop.create({
            data: {
              title: `s${i}`,
              lat: 50 + i,
              lon: 10,
              routeId: r.id,
              routeOrderIdx: i,
              startDate: day(from),
              endDate: day(to),
            },
          })
        )
      );
      setClockForTests(new Date("2026-12-08T09:59:00Z")); // 12-08 23:59 in Kiritimati
      const before = await get("/api/v1/roadtrips");
      setClockForTests(new Date("2026-12-09T10:01:00Z")); // 12-10 00:01
      const during = await get("/api/v1/roadtrips");
      expect(before.body.roadtrips[0]).toMatchObject({ travelDay: null, daysUntil: 2 });
      expect(during.body.roadtrips[0]).toMatchObject({ daysUntil: 0 }); // the start day is both
      expect(during.body.roadtrips[0].travelDay).toMatchObject({ n: 1, m: 5, today: "2026-12-10" });
      expect(during.body.today).toEqual({ date: "2026-12-10", zone: KIRITIMATI });
    });

    it("a workout's times.startedAt is read on the clock of its first vertex", async () => {
      const r = await route("tour");
      await prisma.tripRouteTrack.create({
        data: {
          routeId: r.id,
          source: "gpx",
          startedAt: new Date("2026-06-01T03:30:00Z"),
          endedAt: new Date("2026-06-01T04:30:00Z"),
          geometry: [
            [139.69, 35.68],
            [139.7, 35.69],
          ],
          pointCount: 2,
          distanceKm: 1.2,
        },
      });
      const res = await get(`/api/v1/tours/${r.id}/tracks`);
      expect(res.status).toBe(200);
      expect(res.body.tracks[0].times.startedAt).toMatchObject({
        zone: "Asia/Tokyo",
        local: "2026-06-01T12:30:00",
        precision: "minute",
      });
    });
  });
});
