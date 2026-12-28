import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";

/**
 * companion#148: `/stats/records` carries `furthestPoints` beside `records`,
 * over every domain. The flight-only `northernmost` record stays as it was —
 * an installed app renders its `airportIata`.
 */
describe("GET /stats/records — furthestPoints over every domain", () => {
  let userId: string;
  let otherId: string;
  let cookie: string;
  const portIds: number[] = [];

  const get = (qs = "") => request(app).get(`/api/v1/stats/records${qs}`).set("Cookie", cookie);

  async function flight(iata: string, lat: number, lon: number, status = "flown") {
    return prisma.flight.create({
      data: {
        userId,
        status,
        depIata: iata,
        arrIata: "AAA",
        depLat: lat,
        depLon: lon,
        arrLat: 10,
        arrLon: 10,
        depTimezone: "UTC",
        arrTimezone: "UTC",
        depTimeSemantics: "UTC",
        arrTimeSemantics: "UTC",
        departureTime: new Date("2025-06-01T10:00:00Z"),
        arrivalTime: new Date("2025-06-01T12:00:00Z"),
      },
    });
  }

  async function cruiseAt(
    uid: string,
    lat: number,
    name: string,
    over: { status?: string; start?: string; stop?: { isAtSea?: boolean; port?: boolean } } = {}
  ) {
    const port = await prisma.port.create({ data: { name, lat, lon: 15, isUserAdded: true } });
    portIds.push(port.id);
    return prisma.cruise.create({
      data: {
        userId: uid,
        status: over.status ?? "completed",
        startDate: new Date(over.start ?? "2025-07-01T00:00:00Z"),
        endDate: new Date("2025-07-10T00:00:00Z"),
        stops: {
          create: [
            over.stop?.isAtSea
              ? { dayNumber: 1, isAtSea: true }
              : { dayNumber: 1, portId: port.id },
          ],
        },
      },
    });
  }

  beforeEach(async () => {
    const mk = async (tag: string) =>
      (
        await prisma.user.create({
          data: { username: `furthest-${tag}-${Date.now()}-${Math.random()}`, passwordHash: "x" },
        })
      ).id;
    userId = await mk("a");
    otherId = await mk("b");
    cookie = `auth_token=${generateToken(userId)}`;
    await prisma.userSettings.create({
      data: { userId, enabledDomains: ["flight", "cruise", "poi", "lodging"], data: {} },
    });
  });

  afterEach(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } });
    await prisma.port.deleteMany({ where: { id: { in: portIds.splice(0) } } });
  });

  it("answers the cruise port at 78 N over the airport at 60 N, records unchanged", async () => {
    const leg = await flight("OSL", 60, 11);
    const voyage = await cruiseAt(userId, 78, "Longyearbyen");
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.data.furthestPoints.northernmost).toMatchObject({
      kind: "port",
      lat: 78,
      name: "Longyearbyen",
      source: { kind: "cruise", id: voyage.id },
    });
    expect(res.body.data.furthestPoints.southernmost.source).toEqual({
      kind: "flight",
      id: leg.id,
    });
    const rec = res.body.data.records.find((r: { id: string }) => r.id === "northernmost");
    expect(rec).toMatchObject({ value: 60, airportIata: "OSL" });
  });

  it("answers an airport with its code and the southernmost point; null when empty", async () => {
    expect((await get()).body.data.furthestPoints).toEqual({
      northernmost: null,
      southernmost: null,
    });
    await flight("OSL", 60, 11);
    const p = (await get()).body.data.furthestPoints;
    expect(p.northernmost).toMatchObject({ kind: "airport", iata: "OSL" });
    expect(p.southernmost).toMatchObject({ kind: "airport", lat: 10 });
  });

  it("counts a visited place and carries its id", async () => {
    await flight("OSL", 60, 11);
    const place = await prisma.place.create({
      data: { userId, name: "Nordkapp", lat: 71.17, lon: 25.78, visited: true },
    });
    const n = (await get()).body.data.furthestPoints.northernmost;
    expect(n).toMatchObject({ kind: "place", name: "Nordkapp", refId: place.id });
  });

  it("counts a visited stay's house, not a planned or cancelled one", async () => {
    const mkHouse = async (name: string, lat: number, status: string, checkIn: string) => {
      const l = await prisma.lodging.create({
        data: { userId, name, type: "hotel", lat, lon: 20, visited: true },
      });
      await prisma.lodgingStay.create({
        data: {
          userId,
          lodgingId: l.id,
          status,
          checkIn: new Date(checkIn),
          checkOut: new Date(checkIn.replace("-01T", "-03T")),
          datePrecision: "DAY",
        },
      });
      return l.id;
    };
    await mkHouse("Planned Lodge", 80, "scheduled", "2099-02-01T00:00:00Z");
    await mkHouse("Cancelled Lodge", 79, "cancelled", "2024-02-01T00:00:00Z");
    const ok = await mkHouse("Tromsø Hotel", 69.6, "completed", "2024-02-01T00:00:00Z");
    const n = (await get()).body.data.furthestPoints.northernmost;
    expect(n).toMatchObject({ kind: "lodging", name: "Tromsø Hotel", refId: ok });
    // The app opens a stay, not a house: the latest counted one, never the planned one.
    const stay = (checkIn: string, status: string) =>
      prisma.lodgingStay.create({
        data: {
          userId,
          lodgingId: ok,
          status,
          checkIn: new Date(checkIn),
          checkOut: new Date(checkIn.replace("-01T", "-03T")),
          datePrecision: "DAY",
        },
      });
    const latest = await stay("2025-03-01T00:00:00Z", "completed");
    await stay("2099-03-01T00:00:00Z", "scheduled");
    expect((await get()).body.data.furthestPoints.northernmost.stayId).toBe(latest.id);
  });

  it("ignores planned places, planned cruises, sea days and other users' rows", async () => {
    await flight("OSL", 60, 11);
    await cruiseAt(userId, 85, "Planned Port", { status: "scheduled" });
    await cruiseAt(userId, 84, "Sea Day Port", { stop: { isAtSea: true } });
    await cruiseAt(otherId, 83, "Foreign Port");
    await prisma.place.create({
      data: { userId, name: "Wishlist", lat: 82, lon: 1, visited: false },
    });
    await prisma.place.create({
      data: { userId: otherId, name: "Foreign", lat: 81, lon: 1, visited: true },
    });
    const n = (await get()).body.data.furthestPoints.northernmost;
    expect(n).toMatchObject({ kind: "airport", iata: "OSL" });
  });

  it("links both ports to the counted crossing even if an excluded trip goes farther", async () => {
    await prisma.userSettings.update({ where: { userId }, data: { enabledDomains: ["ferry"] } });
    const crossing = (uid: string, lat: number, status: string) =>
      prisma.ferryJourney.create({
        data: {
          userId: uid,
          depStationName: "North port",
          depLat: lat,
          depLon: 12,
          arrStationName: "South port",
          arrLat: -lat,
          arrLon: 11,
          departureTime: new Date("2025-03-01T10:00:00Z"),
          status,
        },
      });
    const kept = await crossing(userId, 20, "completed");
    await crossing(otherId, 30, "completed");
    await crossing(userId, 40, "scheduled");
    const { northernmost, southernmost } = (await get()).body.data.furthestPoints;
    const source = { kind: "ferry", id: kept.id };
    expect(northernmost).toMatchObject({ kind: "port", lat: 20, source });
    expect(southernmost).toMatchObject({ kind: "port", lat: -20, source });
  });

  it("keeps a domain the account has switched off out", async () => {
    await prisma.userSettings.update({ where: { userId }, data: { enabledDomains: ["flight"] } });
    await flight("OSL", 60, 11);
    await cruiseAt(userId, 78, "Longyearbyen");
    expect((await get()).body.data.furthestPoints.northernmost).toMatchObject({ kind: "airport" });
  });

  it("excludes hidden airports from both points while keeping legacy flight records", async () => {
    await prisma.userSettings.update({ where: { userId }, data: { enabledDomains: ["cruise"] } });
    await flight("OSL", 60, 11);
    await cruiseAt(userId, 42, "Port");
    const { records, furthestPoints } = (await get()).body.data;
    expect(furthestPoints.northernmost).toMatchObject({ kind: "port", lat: 42 });
    expect(furthestPoints.southernmost).toMatchObject({ kind: "port", lat: 42 });
    expect(records).toContainEqual(
      expect.objectContaining({ id: "northernmost", airportIata: "OSL" })
    );
  });

  it("keeps a wishlist place with a past visit out of both lifetime and yearly records", async () => {
    await prisma.place.create({
      data: {
        userId,
        name: "Wishlist",
        lat: 81,
        lon: 12,
        visited: false,
        visits: { create: [{ userId, visitedAt: new Date("2023-05-01T12:00:00Z") }] },
      },
    });
    for (const qs of ["", "?year=2023"]) {
      expect((await get(qs)).body.data.furthestPoints).toEqual({
        northernmost: null,
        southernmost: null,
      });
    }
  });

  it("scopes to the requested year", async () => {
    await flight("OSL", 60, 11);
    await cruiseAt(userId, 78, "Longyearbyen", { start: "2024-07-01T00:00:00Z" });
    await prisma.place.create({
      data: {
        userId,
        name: "Nordkapp",
        visited: true,
        lat: 71.17,
        lon: 25.78,
        visits: { create: [{ userId, visitedAt: new Date("2023-05-01T12:00:00Z") }] },
      },
    });
    const at = async (y: number) => (await get(`?year=${y}`)).body.data.furthestPoints.northernmost;
    expect(await at(2025)).toMatchObject({ kind: "airport", iata: "OSL" });
    expect(await at(2024)).toMatchObject({ kind: "port", name: "Longyearbyen" });
    expect(await at(2023)).toMatchObject({ kind: "place", name: "Nordkapp" });
  });
});
