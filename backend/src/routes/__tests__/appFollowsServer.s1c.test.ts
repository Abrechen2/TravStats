import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";
import { setClockForTests } from "../../shared/time/clock";
import { makeUser } from "../../services/travtrack/__tests__/fixtures";

/**
 * Package S1c of the Companion-follows-the-server spec: the figures the app still computed on the
 * device (lengths, timeline status, rail stations, delays, the way to the airport, the widget's
 * week) now arrive from the server. The clock is pinned at day boundaries in
 * Pacific/Kiritimati (UTC+14), the first calendar day on earth, so a figure read in the host's or
 * UTC's date would be a day off.
 */

const PREFIX = "app-follows-server-s1c-";
const KIRITIMATI = "Pacific/Kiritimati";
const day = (date: string) => new Date(`${date}T00:00:00Z`);

describe("app follows server, S1c", () => {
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
      data: {
        userId,
        enabledDomains: ["flight", "cruise", "lodging", "rail"],
        data: {},
      },
    });
  });

  beforeEach(async () => {
    await prisma.trip.deleteMany({ where: { userId } });
    await prisma.flight.deleteMany({ where: { userId } });
    await prisma.lodging.deleteMany({ where: { userId } });
    await prisma.cruise.deleteMany({ where: { userId } });
    await prisma.tripRoute.deleteMany({ where: { userId } });
    await prisma.railJourney.deleteMany({ where: { userId } });
    await prisma.travTrackPoint.deleteMany({ where: { userId } });
  });

  afterEach(() => setClockForTests(null));

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  describe("span lengths", () => {
    it("trip nights and days: list rows and detail, null without both days, status stays on the row", async () => {
      const dated = await prisma.trip.create({
        data: {
          userId,
          name: "Dated",
          status: "completed",
          startDate: day("2026-03-01"),
          endDate: day("2026-03-04"),
          startDay: day("2026-03-01"),
          endDay: day("2026-03-04"),
        },
      });
      const open = await prisma.trip.create({ data: { userId, name: "Open", status: "planned" } });
      const list = await get("/api/v1/trips");
      const row = (id: string) => list.body.trips.find((t: { id: string }) => t.id === id);
      expect(row(dated.id)).toMatchObject({ nights: 3, days: 4, status: "completed" });
      expect(row(open.id)).toMatchObject({ nights: null, days: null, status: "planned" });
      const detail = await get(`/api/v1/trips/${dated.id}`);
      expect(detail.body.trip).toMatchObject({ nights: 3, days: 4 });
    });

    it("a same-day trip is 0 nights and 1 day, not null", async () => {
      const t = await prisma.trip.create({
        data: {
          userId,
          name: "Tagesausflug",
          startDate: day("2026-03-01"),
          endDate: day("2026-03-01"),
          startDay: day("2026-03-01"),
          endDay: day("2026-03-01"),
        },
      });
      const res = await get(`/api/v1/trips/${t.id}`);
      expect(res.body.trip).toMatchObject({ nights: 0, days: 1 });
    });

    it("cruise nights on list and detail; null for an undated cruise", async () => {
      const c = await prisma.cruise.create({
        data: {
          userId,
          startDate: day("2026-12-20"),
          endDate: day("2026-12-27"),
          startDay: day("2026-12-20"),
          endDay: day("2026-12-27"),
          status: "booked",
        },
      });
      const undated = await prisma.cruise.create({ data: { userId, status: "booked" } });
      const list = await get("/api/v1/cruises");
      const byId = (id: string) => list.body.data.find((x: { id: string }) => x.id === id);
      expect(byId(c.id).nights).toBe(7);
      expect(byId(undated.id).nights).toBeNull();
      const detail = await get(`/api/v1/cruises/${c.id}`);
      expect(detail.body.data.nights).toBe(7);
    });

    it("roadtrip days (span, both ends counted) on list and detail", async () => {
      const r = await prisma.tripRoute.create({
        data: { userId, name: "rt", mode: "road", kind: "roadtrip" },
      });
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
      const list = await get("/api/v1/roadtrips");
      expect(list.body.roadtrips[0].days).toBe(5);
      const detail = await get(`/api/v1/roadtrips/${r.id}`);
      expect(detail.body.days).toBe(5);
    });

    it("stay nights: the span for an exact stay, the explicit count for a vague one, null for neither; times.checkOut is the day", async () => {
      const lodging = await prisma.lodging.create({ data: { userId, name: "Hotel Sonne" } });
      const exact = await prisma.lodgingStay.create({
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
      const vague = await prisma.lodgingStay.create({
        data: {
          userId,
          lodgingId: lodging.id,
          checkIn: day("2026-06-01"),
          checkOut: day("2026-06-30"),
          checkInDate: day("2026-06-01"),
          checkOutDate: day("2026-06-30"),
          datePrecision: "MONTH",
          nights: 5,
          status: "booked",
        },
      });
      const unknown = await prisma.lodgingStay.create({
        data: { userId, lodgingId: lodging.id, datePrecision: "NONE", status: "booked" },
      });
      const lodgingRes = await get("/api/v1/lodging");
      const stays = lodgingRes.body.data[0].stays as Array<{ id: string; nights: number | null }>;
      const n = (id: string) => stays.find((s) => s.id === id)?.nights;
      expect(n(exact.id)).toBe(3);
      expect(n(vague.id)).toBe(5);
      expect(n(unknown.id)).toBeNull();

      const flat = await get("/api/v1/lodging/stays");
      const row = flat.body.data.find((s: { id: string }) => s.id === exact.id);
      expect(row.nights).toBe(3);
      expect(row.times.checkOut).toEqual({ date: "2026-12-13", zone: null, precision: "day" });
    });
  });

  describe("GET /trips/:id timeline: reached", () => {
    it("a stop, a stay and a flight flip at their own zone's day boundary, not the traveller's", async () => {
      const trip = await prisma.trip.create({ data: { userId, name: "Timeline" } });
      // Stop with a real instant: 2026-12-10 12:00 in Tokyo = 03:00Z.
      await prisma.tripStop.create({
        data: {
          tripId: trip.id,
          title: "Tokyo",
          startUtc: new Date("2026-12-10T03:00:00Z"),
          endUtc: new Date("2026-12-10T08:00:00Z"),
          stopZone: "Asia/Tokyo",
          startDate: new Date("2026-12-10T12:00:00Z"),
          endDate: new Date("2026-12-10T17:00:00Z"),
          precision: "minute",
        },
      });
      const lodging = await prisma.lodging.create({ data: { userId, name: "Hotel Tokyo" } });
      await prisma.lodgingStay.create({
        data: {
          userId,
          tripId: trip.id,
          lodgingId: lodging.id,
          stayZone: "Asia/Tokyo",
          checkIn: day("2026-12-10"),
          checkOut: day("2026-12-12"),
          checkInDate: day("2026-12-10"),
          checkOutDate: day("2026-12-12"),
          status: "booked",
        },
      });
      await prisma.flight.create({
        data: {
          userId,
          tripId: trip.id,
          depIata: "MUC",
          arrIata: "NRT",
          depLat: 48.35,
          depLon: 11.78,
          arrLat: 35.77,
          arrLon: 140.39,
          departureTime: new Date("2026-12-09T10:00:00Z"),
          arrivalTime: new Date("2026-12-10T06:00:00Z"),
          depTimeSemantics: "UTC",
          arrTimeSemantics: "UTC",
          depTimezone: "Europe/Berlin",
          arrTimezone: "Asia/Tokyo",
          status: "scheduled",
        },
      });
      const reached = async (iso: string) => {
        setClockForTests(new Date(iso));
        const t = (await get(`/api/v1/trips/${trip.id}`)).body.trip;
        return {
          stop: t.stops[0].reached,
          stay: t.lodgingStays[0].reached,
          flight: t.flights[0].reached,
        };
      };
      // The Tokyo stay begins 2026-12-09T15:00Z (00:00 JST on the 10th). Kiritimati is already
      // on the 10th at 2026-12-09T10:00Z, so a traveller-zone reading would flip the stay 5 h early.
      expect(await reached("2026-12-09T09:59:00Z")).toEqual({
        stop: false,
        stay: false,
        flight: false,
      });
      expect(await reached("2026-12-09T10:01:00Z")).toEqual({
        stop: false,
        stay: false,
        flight: true,
      });
      expect(await reached("2026-12-09T14:59:00Z")).toMatchObject({ stay: false });
      expect(await reached("2026-12-09T15:01:00Z")).toMatchObject({ stay: true, stop: false });
      expect(await reached("2026-12-10T03:01:00Z")).toEqual({
        stop: true,
        stay: true,
        flight: true,
      });
    });

    it("an entry with no start is null, never false", async () => {
      const trip = await prisma.trip.create({ data: { userId, name: "Leer" } });
      await prisma.tripStop.create({ data: { tripId: trip.id, title: "Irgendwann" } });
      const t = (await get(`/api/v1/trips/${trip.id}`)).body.trip;
      expect(t.stops[0].reached).toBeNull();
    });
  });

  describe("GET /stats/hero: railStations and delayedFlights", () => {
    const ride = (dep: string, arr: string, at: string, extra: Record<string, unknown> = {}) =>
      prisma.railJourney.create({
        data: {
          userId,
          status: "completed",
          depStationName: dep,
          arrStationName: arr,
          depLat: 48.1,
          depLon: 11.5,
          arrLat: 48.4,
          arrLon: 9.9,
          depTimezone: "Europe/Berlin",
          arrTimezone: "Europe/Berlin",
          departureTime: new Date(at),
          arrivalTime: new Date(new Date(at).getTime() + 3_600_000),
          ...extra,
        },
      });

    it("counts distinct stations across rides, scoped by the year the ride left in; null with no ride", async () => {
      const empty = await get("/api/v1/stats/hero");
      expect(empty.body.railStations).toBeNull();

      await ride("München Hbf", "Ulm Hbf", "2025-05-01T08:00:00Z");
      await ride("Ulm Hbf", "München Hbf", "2025-05-02T08:00:00Z"); // same two stations
      await ride("münchen  hbf", "Augsburg Hbf", "2026-01-01T08:00:00Z"); // name case/space folds
      await ride("Tram Stop", "Tram Stop 2", "2026-02-01T08:00:00Z", { transitMode: "tram" });
      const all = await get("/api/v1/stats/hero");
      expect(all.body.railStations).toBe(3);
      const y2025 = await get("/api/v1/stats/hero?year=2025");
      expect(y2025.body.railStations).toBe(2);
      const y2024 = await get("/api/v1/stats/hero?year=2024");
      expect(y2024.body.railStations).toBeNull();
    });

    it("counts delayed flights by the punctuality rule (15 min is already late), null without delay data", async () => {
      const f = (delayMinutes: number | null, dep: string) =>
        prisma.flight.create({
          data: {
            userId,
            depIata: "MUC",
            arrIata: "VIE",
            depLat: 48.35,
            depLon: 11.78,
            arrLat: 48.11,
            arrLon: 16.57,
            departureTime: new Date(dep),
            arrivalTime: new Date(new Date(dep).getTime() + 3_600_000),
            status: "flown",
            delayMinutes,
          },
        });
      await f(null, "2025-03-01T10:00:00Z");
      expect((await get("/api/v1/stats/hero")).body.delayedFlights).toBeNull();
      await f(14, "2025-03-02T10:00:00Z");
      await f(15, "2025-03-03T10:00:00Z");
      await f(90, "2026-03-04T10:00:00Z");
      expect((await get("/api/v1/stats/hero")).body.delayedFlights).toBe(2);
      expect((await get("/api/v1/stats/hero?year=2025")).body.delayedFlights).toBe(1);
      const punct = await get("/api/v1/stats/punctuality");
      expect(punct.body.delayedFlights).toBe(2);
    });
  });

  describe("flight phase toAirport, progress and etaAtAirport", () => {
    const DEP = "2026-12-10T12:00:00Z";
    let flightId: string;
    beforeEach(async () => {
      const f = await prisma.flight.create({
        data: {
          userId,
          depIata: "MUC",
          arrIata: "JFK",
          depLat: 48.35,
          depLon: 11.78,
          arrLat: 40.64,
          arrLon: -73.78,
          departureTime: new Date(DEP),
          arrivalTime: new Date("2026-12-10T20:00:00Z"),
          depTimeSemantics: "UTC",
          arrTimeSemantics: "UTC",
          depTimezone: "Europe/Berlin",
          arrTimezone: "America/New_York",
          status: "scheduled",
        },
      });
      flightId = f.id;
    });

    const fix = (iso: string, lat: number, lon: number, speedMps: number | null = null) =>
      prisma.travTrackPoint.create({
        data: {
          userId,
          t: new Date(iso),
          tS: Math.floor(Date.parse(iso) / 1000),
          lat,
          lon,
          speedMps,
          origin: "companion:test",
          originRef: `${iso}:${lat}:${lon}`,
        },
      });

    it("phase toAirport sits between 3 h and 45 min before departure, boundary to the minute", async () => {
      const phase = async (iso: string) => {
        setClockForTests(new Date(iso));
        return (await get(`/api/v1/flights/${flightId}`)).body.phase;
      };
      expect(await phase("2026-12-10T08:59:00Z")).toBe("scheduled");
      expect(await phase("2026-12-10T09:00:00Z")).toBe("toAirport");
      expect(await phase("2026-12-10T11:14:00Z")).toBe("toAirport");
      expect(await phase("2026-12-10T11:15:00Z")).toBe("boarding");
    });

    it("progress and etaAtAirport come from the latest fresh fix; null without one", async () => {
      setClockForTests(new Date("2026-12-10T10:00:00Z"));
      const none = (await get("/api/v1/flights/next")).body.flight;
      expect(none).toMatchObject({ phase: "toAirport", progress: null, etaAtAirport: null });

      // Window opened 09:00Z: ~55 km out (Augsburg-ish); now ~27 km out, moving 20 m/s.
      await fix("2026-12-10T09:05:00Z", 48.35, 11.78 + 0.74);
      await fix("2026-12-10T09:58:00Z", 48.35, 11.78 + 0.37, 20);
      const res = (await get("/api/v1/flights/next")).body.flight;
      expect(res.progress).toBeGreaterThan(0.4);
      expect(res.progress).toBeLessThan(0.6);
      // ~27.4 km at 20 m/s = ~1370 s after now (10:00:00Z) = ~10:22:50Z, on Berlin's clock.
      expect(res.etaAtAirport.zone).toBe("Europe/Berlin");
      const etaMs = Date.parse(res.etaAtAirport.utc);
      expect(etaMs).toBeGreaterThan(Date.parse("2026-12-10T10:20:00Z"));
      expect(etaMs).toBeLessThan(Date.parse("2026-12-10T10:26:00Z"));
      expect(res.etaAtAirport.local.startsWith("2026-12-10T11:2")).toBe(true);
    });

    it("a fix older than 15 minutes is no position: both null, and not moving gives no ETA", async () => {
      setClockForTests(new Date("2026-12-10T10:00:00Z"));
      await fix("2026-12-10T09:44:00Z", 48.35, 11.9, 20);
      const stale = (await get("/api/v1/flights/next")).body.flight;
      expect(stale).toMatchObject({ progress: null, etaAtAirport: null });

      await fix("2026-12-10T09:59:00Z", 48.35, 11.9, 0.2);
      const parked = (await get("/api/v1/flights/next")).body.flight;
      expect(parked.etaAtAirport).toBeNull();
      expect(typeof parked.progress).toBe("number");
    });

    it("the speed is read from one source: a second device's fix is not movement", async () => {
      setClockForTests(new Date("2026-12-10T10:00:00Z"));
      const other = (iso: string, lon: number) =>
        prisma.travTrackPoint.create({
          data: {
            userId,
            t: new Date(iso),
            tS: Math.floor(Date.parse(iso) / 1000),
            lat: 48.35,
            lon,
            origin: "companion:other",
            originRef: `${iso}:o`,
          },
        });
      await other("2026-12-10T09:50:00Z", 12.3); // 50 km away on another device, 10 min ago
      await fix("2026-12-10T09:59:00Z", 48.35, 11.9); // this device, no reported speed
      const res = (await get("/api/v1/flights/next")).body.flight;
      expect(res.etaAtAirport).toBeNull();
    });

    it("at the airport progress is 1; outside toAirport both stay null", async () => {
      setClockForTests(new Date("2026-12-10T10:00:00Z"));
      await fix("2026-12-10T09:59:00Z", 48.352, 11.781, 0);
      expect((await get("/api/v1/flights/next")).body.flight.progress).toBe(1);
      setClockForTests(new Date("2026-12-10T06:00:00Z"));
      await fix("2026-12-10T05:59:00Z", 48.5, 11.9, 10);
      const early = (await get("/api/v1/flights/next")).body.flight;
      expect(early).toMatchObject({ phase: "scheduled", progress: null, etaAtAirport: null });
    });
  });

  describe("days7 for the widget", () => {
    it("the trips list gives the under-way trip its week, in the traveller's zone, and no other row", async () => {
      await prisma.trip.create({
        data: {
          userId,
          name: "Läuft",
          startDate: day("2026-12-09"),
          endDate: day("2026-12-12"),
          startDay: day("2026-12-09"),
          endDay: day("2026-12-12"),
        },
      });
      await prisma.trip.create({
        data: {
          userId,
          name: "Später",
          startDate: day("2026-12-20"),
          endDate: day("2026-12-22"),
          startDay: day("2026-12-20"),
          endDay: day("2026-12-22"),
        },
      });
      // 2026-12-10 00:01 in Kiritimati = 2026-12-09T10:01Z.
      setClockForTests(new Date("2026-12-09T10:01:00Z"));
      const res = await get("/api/v1/trips");
      const running = res.body.trips.find((t: { name: string }) => t.name === "Läuft");
      const later = res.body.trips.find((t: { name: string }) => t.name === "Später");
      expect(later.days7).toBeNull();
      expect(running.days7).toHaveLength(7);
      // Day boundaries are Kiritimati midnights: 2026-12-10 00:00 +14 = 2026-12-09T10:00Z.
      expect(running.days7[0]).toEqual({
        fromUtc: "2026-12-09T10:00:00.000Z",
        daysUntil: null,
        travelDay: { n: 2, m: 4 },
      });
      expect(running.days7[2].travelDay).toEqual({ n: 4, m: 4 });
      expect(running.days7[3].travelDay).toBeNull();
      expect(running.days7[6].fromUtc).toBe("2026-12-15T10:00:00.000Z");
    });

    it("/upcoming entries carry the countdown as read on each day of the week", async () => {
      await prisma.trip.create({
        data: {
          userId,
          name: "Bald",
          status: "planned",
          startDate: day("2099-05-12"),
          endDate: day("2099-05-14"),
          startDay: day("2099-05-12"),
          endDay: day("2099-05-14"),
        },
      });
      setClockForTests(new Date("2099-05-09T10:01:00Z")); // 2099-05-10 00:01 in Kiritimati
      const res = await get("/api/v1/upcoming");
      const entry = res.body.data.entries.find((e: { domain: string }) => e.domain === "trip");
      expect(entry.days7.map((d: { daysUntil: number | null }) => d.daysUntil)).toEqual([
        2,
        1,
        0,
        null,
        null,
        null,
        null,
      ]);
      expect(entry.days7[2].travelDay).toEqual({ n: 1, m: 3 });
      expect(entry.days7[4].travelDay).toEqual({ n: 3, m: 3 });
      expect(entry.days7[5].travelDay).toBeNull();
      expect(entry.endDay).toBeUndefined();
    });
  });

  describe("/upcoming reads the injected clock; a cruise's days7 is the row's own day", () => {
    it("a trip that began before the pinned clock is not upcoming, one after it is (real now is earlier)", async () => {
      for (const [name, from] of [
        ["Vorbei", "2099-05-12"],
        ["Kommt", "2099-06-05"],
      ]) {
        await prisma.trip.create({
          data: {
            userId,
            name,
            status: "planned",
            startDate: day(from),
            endDate: day(from),
            startDay: day(from),
            endDay: day(from),
          },
        });
      }
      setClockForTests(new Date("2099-06-01T12:00:00Z"));
      const res = await get("/api/v1/upcoming");
      const names = res.body.data.entries.map((e: { primary: string }) => e.primary);
      expect(names).toEqual(["Kommt"]);
    });

    it("days7.travelDay of a cruise equals the cruise row's travelDay on that day (n = stop dayNumber)", async () => {
      const cruise = await prisma.cruise.create({
        data: {
          userId,
          startDate: day("2099-05-12"),
          endDate: day("2099-05-16"),
          startDay: day("2099-05-12"),
          endDay: day("2099-05-16"),
          status: "booked",
        },
      });
      // The cruise's own numbering skips 2: day 3 falls on the third stop's date, not list position.
      for (const [dayNumber, date] of [
        [1, "2099-05-12"],
        [3, "2099-05-14"],
        [4, "2099-05-15"],
      ] as const) {
        await prisma.cruiseStop.create({
          data: {
            cruiseId: cruise.id,
            dayNumber,
            date: day(date),
            stopDate: day(date),
            isAtSea: true,
          },
        });
      }
      setClockForTests(new Date("2099-05-09T10:01:00Z")); // 2099-05-10 00:01 in Kiritimati
      const up = await get("/api/v1/upcoming");
      const entry = up.body.data.entries.find((e: { domain: string }) => e.domain === "cruise");
      for (const [i, date] of [
        [2, "2099-05-12"],
        [4, "2099-05-14"],
        [5, "2099-05-15"],
      ] as const) {
        const row = (rowIndex: number) => rowIndex; // keep the index readable below
        void row;
        // The same day, read by the cruise row itself: pin the clock to that date's start.
        setClockForTests(new Date(Date.parse(`${date}T00:00:00Z`) - 14 * 3_600_000 + 60_000));
        const list = await get("/api/v1/cruises");
        const rowDay = list.body.data[0].travelDay;
        expect(rowDay).not.toBeNull();
        expect(entry.days7[i].travelDay).toEqual({ n: rowDay.n, m: rowDay.m });
      }
      // And the skip is real: the 14th is day 3, not 3 by position of the date alone.
      expect(entry.days7[4].travelDay.n).toBe(3);
    });
  });

  describe("/stats/lodging?year= already carries topCities", () => {
    it("geography.topCities follows the year", async () => {
      const lodging = await prisma.lodging.create({
        data: { userId, name: "H", city: "Lissabon", country: "Portugal", lat: 38.7, lon: -9.1 },
      });
      await prisma.lodgingStay.create({
        data: {
          userId,
          lodgingId: lodging.id,
          checkIn: day("2025-05-01"),
          checkOut: day("2025-05-03"),
          checkInDate: day("2025-05-01"),
          checkOutDate: day("2025-05-03"),
          status: "completed",
        },
      });
      const y2025 = await get("/api/v1/stats/lodging?year=2025");
      const y2024 = await get("/api/v1/stats/lodging?year=2024");
      expect(JSON.stringify(y2025.body)).toContain("Lissabon");
      expect(JSON.stringify(y2024.body)).not.toContain("Lissabon");
    });
  });
});
