import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";
import { setClockForTests } from "../../shared/time/clock";
import { makeUser } from "../../services/travtrack/__tests__/fixtures";

/**
 * Figures the Companion still derived after S1 and now reads from the server (spec
 * 2026-12-06-app-follows-server, S1b): cruise days clipped to a year, the poster figures per year
 * and the account-wide airports / ports / bus stops. Every test names the bug it guards; the
 * clock and the zone are the odd ones (Kiritimati, UTC+14) so a year read off the host's or UTC's
 * calendar lands on the wrong side of New Year.
 */

const PREFIX = "app-follows-server-s1b-";
const KIRITIMATI = "Pacific/Kiritimati";
const day = (date: string) => new Date(`${date}T00:00:00Z`);

describe("app follows server, S1b", () => {
  let userId: string;
  let cookie: string;
  const get = (path: string) => request(app).get(path).set("Cookie", cookie);

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
    cookie = `auth_token=${generateToken(userId)}`;
    await prisma.userSettings.create({
      data: {
        userId,
        enabledDomains: ["flight", "cruise", "lodging", "poi", "bus", "ferry"],
        data: {},
      },
    });
  });

  beforeEach(async () => {
    await prisma.flight.deleteMany({ where: { userId } });
    await prisma.lodging.deleteMany({ where: { userId } });
    await prisma.cruise.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
    await prisma.busJourney.deleteMany({ where: { userId } });
    await prisma.ferryJourney.deleteMany({ where: { userId } });
    setClockForTests(new Date("2026-06-01T12:00:00Z"));
  });

  afterEach(() => setClockForTests(null));

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  let portSeq = 0;
  const code = () =>
    `T${Date.now().toString(36).slice(-3).toUpperCase()}${portSeq}`.slice(0, 5).padEnd(5, "X");
  const port = (name: string, extra: Record<string, unknown> = {}) => {
    portSeq += 1;
    return prisma.port.create({
      data: {
        name: `${name} ${Date.now()}-${portSeq}`,
        city: name,
        lat: 50 + portSeq * 0.01,
        lon: 8 + portSeq * 0.01,
        isUserAdded: true,
        ...extra,
      },
    });
  };

  const sail = async (from: string, to: string, status = "completed", portIds: number[] = []) =>
    prisma.cruise.create({
      data: {
        userId,
        status,
        startDate: day(from),
        endDate: day(to),
        startDay: day(from),
        endDay: day(to),
        stops: {
          create: portIds.map((portId, i) => ({ portId, dayNumber: i + 1, date: day(from) })),
        },
      },
    });

  describe("GET /stats/cruise?year= daysAboard", () => {
    it("a cruise over New Year splits its days between the two years instead of giving all to the start year", async () => {
      await sail("2024-12-30", "2025-01-02");
      expect((await get("/api/v1/stats/cruise?year=2024")).body.daysAboard).toBe(2);
      expect((await get("/api/v1/stats/cruise?year=2025")).body.daysAboard).toBe(2);
    });

    it("is null, not 0, with no sailed cruise in the year, with only a cancelled one, and without ?year=", async () => {
      await sail("2024-12-30", "2025-01-02");
      await sail("2026-03-01", "2026-03-05", "cancelled");
      expect((await get("/api/v1/stats/cruise?year=2026")).body.daysAboard).toBeNull();
      expect((await get("/api/v1/stats/cruise")).body.daysAboard).toBeNull();
    });

    it("sums several cruises of the year and counts a single-day cruise as one day", async () => {
      await sail("2025-05-01", "2025-05-03");
      await sail("2025-07-10", "2025-07-10");
      expect((await get("/api/v1/stats/cruise?year=2025")).body.daysAboard).toBe(4);
    });
  });

  describe("GET /stats/poster?year=", () => {
    it("daysAboard is the same figure as /stats/cruise for a New-Year cruise, in both years", async () => {
      await sail("2024-12-30", "2025-01-02");
      for (const year of [2024, 2025]) {
        const cruise = (await get(`/api/v1/stats/cruise?year=${year}`)).body.daysAboard;
        const poster = (await get(`/api/v1/stats/poster?year=${year}`)).body.sea;
        expect(cruise).toBe(2);
        // 2025: the cruise departed in 2024, so the poster has no sea body; 2024 carries the figure.
        if (year === 2024) expect(poster.daysAboard).toBe(cruise);
        else expect(poster).toBeNull();
      }
    });

    it("rejects a request without a year", async () => {
      expect((await get("/api/v1/stats/poster")).status).toBe(400);
    });

    it("answers all three bodies null (not zeros) for a year with nothing in it", async () => {
      const res = await get("/api/v1/stats/poster?year=2019");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ year: 2019, sea: null, stay: null, place: null });
    });

    it("sea: counts the year's departures, clips days aboard, names ship and top port", async () => {
      const [kiel, oslo] = await Promise.all([
        port("Kiel", { unlocode: code(), country: "Germany" }),
        port("Oslo", { unlocode: code(), country: "Norway" }),
      ]);
      const ship = await prisma.ship.create({
        data: { name: `Posterschiff ${Date.now()}`, cruiseLine: "T", isUserAdded: true },
      });
      const a = await sail("2024-12-30", "2025-01-02", "completed", [kiel.id, oslo.id, kiel.id]);
      await prisma.cruise.update({ where: { id: a.id }, data: { shipId: ship.id } });
      await sail("2023-08-01", "2023-08-03", "completed", [oslo.id]); // another year
      const res = await get("/api/v1/stats/poster?year=2024");
      expect(res.body.sea).toEqual({
        cruises: 1,
        daysAboard: 2,
        ports: 2,
        countries: 2,
        atSea: 0,
        km: null,
        ship: ship.name,
        topPort: "Kiel",
      });
      // The 2025 poster has no sea body: the cruise belongs to the year it departed in.
      expect((await get("/api/v1/stats/poster?year=2025")).body.sea).toBeNull();
    });

    it("stay: counts nights, cities, chain-less nights and the longest stay; skips cancelled and unfinished stays", async () => {
      const stay = (lodgingId: string, from: string, to: string, status = "completed") =>
        prisma.lodgingStay.create({
          data: {
            userId,
            lodgingId,
            checkIn: day(from),
            checkOut: day(to),
            status,
            stayZone: "Europe/Berlin",
          },
        });
      const berlin = await prisma.lodging.create({
        data: { userId, name: "Haus Berlin", city: "Berlin" },
      });
      const rome = await prisma.lodging.create({
        data: { userId, name: "Casa Roma", city: "Rom" },
      });
      await stay(berlin.id, "2025-03-01", "2025-03-05");
      await stay(rome.id, "2025-06-01", "2025-06-03");
      await stay(rome.id, "2025-07-01", "2025-07-04", "cancelled");
      await stay(rome.id, "2026-12-20", "2026-12-24"); // not over at the pinned clock
      const res = await get("/api/v1/stats/poster?year=2025");
      expect(res.body.stay).toEqual({
        stays: 2,
        nights: 6,
        cities: 2,
        noChainNights: 6,
        longest: 4,
        topCity: "Berlin",
      });
      expect((await get("/api/v1/stats/poster?year=2026")).body.stay).toBeNull();
    });

    it("place: files a visit under the year of the PLACE's own day (31 Dec 23:59 and 1 Jan 00:01 in Kiritimati)", async () => {
      const place = await prisma.place.create({
        data: {
          userId,
          name: "Strand",
          lat: 1.9,
          lon: -157.4,
          city: "Kiritimati",
          isoCountryCode: "KI",
          visited: true,
        },
      });
      const visit = (at: string) =>
        prisma.placeVisit.create({
          data: {
            placeId: place.id,
            userId,
            visitedAt: new Date(at),
            visitedAtUtc: new Date(at),
            visitedZone: KIRITIMATI,
          },
        });
      await visit("2025-12-31T09:59:00Z"); // 23:59 on 31 Dec on the island
      await visit("2025-12-31T10:01:00Z"); // 00:01 on 1 Jan on the island
      await prisma.placeVisit.create({ data: { placeId: place.id, userId, visitedAt: null } }); // undated: no year
      const y2025 = (await get("/api/v1/stats/poster?year=2025")).body.place;
      const y2026 = (await get("/api/v1/stats/poster?year=2026")).body.place;
      expect(y2025).toEqual({
        places: 1,
        visits: 1,
        cities: 1,
        countries: 1,
        topCity: "Kiritimati",
        topPlace: "Strand",
      });
      expect(y2026).toMatchObject({ places: 1, visits: 1 });
    });

    it("place: topPlace ranks places, not names (two same-named places do not pool their visits)", async () => {
      const mk = (name: string) =>
        prisma.place.create({ data: { userId, name, lat: 1, lon: 1, visited: true } });
      const [m1, m2, cafe] = await Promise.all([mk("Museum"), mk("Museum"), mk("Café")]);
      const visit = (placeId: string, n: number) =>
        prisma.placeVisit.createMany({
          data: Array.from({ length: n }, (_, i) => ({
            placeId,
            userId,
            visitedAt: new Date(`2025-03-0${i + 1}T10:00:00Z`),
            visitedAtUtc: new Date(`2025-03-0${i + 1}T10:00:00Z`),
            visitedZone: "UTC",
          })),
        });
      await visit(m1.id, 2);
      await visit(m2.id, 2);
      await visit(cafe.id, 3);
      expect((await get("/api/v1/stats/poster?year=2025")).body.place.topPlace).toBe("Café");
    });

    it("daysAboard: a cruise whose end exists only as the legacy date still counts its days", async () => {
      await prisma.cruise.create({
        data: {
          userId,
          status: "completed",
          startDay: day("2025-12-30"),
          startDate: day("2025-12-30"),
          endDate: day("2026-01-02"),
        },
      });
      expect((await get("/api/v1/stats/cruise?year=2026")).body.daysAboard).toBe(2);
    });

    it("place: a visit dated after the clock has not happened and files in no year", async () => {
      const place = await prisma.place.create({
        data: { userId, name: "Später", lat: 1, lon: 1, visited: false },
      });
      await prisma.placeVisit.create({
        data: {
          placeId: place.id,
          userId,
          visitedAt: new Date("2026-09-01T10:00:00Z"),
          visitedAtUtc: new Date("2026-09-01T10:00:00Z"),
          visitedZone: "UTC",
        },
      });
      expect((await get("/api/v1/stats/poster?year=2026")).body.place).toBeNull();
    });
  });

  describe("GET /stats/hero airports, ports, busStops", () => {
    const flight = (iata: [string, string], extra: Record<string, unknown> = {}) =>
      prisma.flight.create({
        data: {
          userId,
          depIata: iata[0],
          arrIata: iata[1],
          depLat: 48,
          depLon: 11,
          arrLat: 50,
          arrLon: 8,
          departureTime: new Date("2025-03-01T10:00:00Z"),
          arrivalTime: new Date("2025-03-01T11:00:00Z"),
          depTimeSemantics: "UTC",
          arrTimeSemantics: "UTC",
          depTimezone: "Europe/Berlin",
          arrTimezone: "Europe/Berlin",
          status: "flown",
          ...extra,
        },
      });
    const ride = (dep: string, arr: string, at: string, status = "completed") => ({
      userId,
      depStationName: dep,
      arrStationName: arr,
      depLat: 1,
      depLon: 1,
      arrLat: 2,
      arrLon: 2,
      departureTime: new Date(at),
      depTimezone: "UTC",
      arrTimezone: "UTC",
      status,
    });

    it("counts distinct ports and bus stops account-wide (no trip needed), not cancelled or planned ones, and scopes them to ?year=", async () => {
      await flight(["MUC", "FRA"]);
      await flight(["FRA", "MUC"], {
        departureTime: new Date("2025-04-01T10:00:00Z"),
        arrivalTime: new Date("2025-04-01T11:00:00Z"),
      });
      const [kiel, oslo] = await Promise.all([port("Kiel"), port("Oslo")]);
      await sail("2025-05-01", "2025-05-03", "completed", [kiel.id, oslo.id, kiel.id]);
      await sail("2024-05-01", "2024-05-03", "completed", [oslo.id]);
      await sail("2025-06-01", "2025-06-03", "cancelled", [(await port("Nirgends")).id]);
      await prisma.ferryJourney.create({
        data: ride("Rostock Hafen", "Trelleborg", "2025-05-10T08:00:00Z"),
      });
      await prisma.busJourney.createMany({
        data: [
          ride("ZOB Berlin", "ZOB Hamburg", "2025-02-01T08:00:00Z"),
          ride("ZOB Hamburg", "ZOB Berlin", "2025-02-02T08:00:00Z"),
          ride("ZOB Berlin", "ZOB Bremen", "2024-02-01T08:00:00Z"),
          ride("ZOB Berlin", "Geplant", "2025-08-01T08:00:00Z", "scheduled"),
        ],
      });
      const all = (await get("/api/v1/stats/hero")).body;
      expect(all).toMatchObject({ airports: 2, busStops: 3 });
      // Kiel, Oslo (both years) and the two ferry terminals; the cancelled cruise's port is no visit.
      expect(all.ports).toBe(4);
      const y2025 = (await get("/api/v1/stats/hero?year=2025")).body;
      expect(y2025).toMatchObject({ airports: 2, ports: 4, busStops: 2 });
      const y2024 = (await get("/api/v1/stats/hero?year=2024")).body;
      expect(y2024).toMatchObject({ airports: 0, ports: 1, busStops: 2 });
    });

    it("answers 0 for an account with none of them (a count, not an abstention)", async () => {
      expect((await get("/api/v1/stats/hero")).body).toMatchObject({
        airports: 0,
        ports: 0,
        busStops: 0,
      });
    });
  });
});
