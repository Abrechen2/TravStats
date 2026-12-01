jest.mock("../../services/plugins/ask", () => ({
  ...jest.requireActual("../../services/plugins/ask"),
  askPlugins: jest.fn(),
}));
jest.mock("../../services/geo/photon", () => ({
  ...jest.requireActual("../../services/geo/photon"),
  reversePlacesDetailed: jest.fn(),
}));
jest.mock("../../services/geo/nominatim", () => ({
  ...jest.requireActual("../../services/geo/nominatim"),
  reverseGeocodeDetailed: jest.fn(),
}));

import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { clearStayIdentityCache } from "../../services/dawarich/stays/identity";
import { askPlugins } from "../../services/plugins/ask";
import { reverseGeocodeDetailed } from "../../services/geo/nominatim";
import { reversePlacesDetailed } from "../../services/geo/photon";
import { travTrackSwitches } from "../../services/travtrack/__tests__/switches";
import { makeUser, storePoint, wipeTravTrack } from "../../services/travtrack/__tests__/fixtures";
import { generateToken } from "../../utils/jwt";

/**
 * Accepting a name in the day view makes the place and the place visit (prod, 01.12.2026, rc.60:
 * "Hotel Kronelamm im Schwarzwald" was accepted for a stop and found nowhere under Orte, because
 * only a `travtrack_stop_places` name was written).
 */

const PREFIX = "travtrack-dayaccept-";
const MIN = 60_000;
const DAY_START = Date.parse("2026-11-29T23:00:00Z"); // 30 Nov 00:00 in Berlin
const T0 = DAY_START + 11 * 60 * MIN + 26 * MIN; // 11:26 local
const LAT0 = 48.5;
const LON0 = 8.4;

describe("TravTrack — an accepted name in the day view makes a place and a visit", () => {
  const switches = travTrackSwitches();
  let userId: string;
  let cookie: string;

  const getDay = () =>
    request(app).get("/api/v1/travtrack/day").query({ date: "2026-11-30" }).set("Cookie", cookie);
  const accept = (name: string | null) =>
    request(app)
      .put("/api/v1/travtrack/stops/place")
      .set("Cookie", cookie)
      .send({
        fromMs: T0,
        untilMs: T0 + 115 * MIN,
        place: name === null ? null : { name, lat: LAT0, lon: LON0 },
      });

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
    cookie = `auth_token=${generateToken(userId)}`;
  });

  beforeEach(async () => {
    await switches.set({ beta: true, config: true });
    await wipeTravTrack([userId]);
    await prisma.dawarichStay.deleteMany({ where: { userId } });
    await prisma.travTrackStopPlace.deleteMany({ where: { userId } });
    await prisma.placeVisit.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
    await prisma.suggestionPlugin.deleteMany({ where: { userId } });
    await prisma.userSettings.deleteMany({ where: { userId } });
    await prisma.userSettings.create({
      data: { userId, data: { display: { timezone: "Europe/Berlin" } } },
    });
    clearStayIdentityCache();
    (askPlugins as jest.Mock).mockReset().mockResolvedValue({ answers: [] });
    (reversePlacesDetailed as jest.Mock).mockResolvedValue({ results: [], degraded: false });
    (reverseGeocodeDetailed as jest.Mock).mockResolvedValue({ parts: null, degraded: false });
    for (let m = 0; m <= 115; m += 5)
      await storePoint(userId, {
        t: T0 + m * MIN,
        lat: LAT0,
        lon: LON0,
        accuracyM: 5,
        motion: "stationary",
      });
  });

  afterAll(async () => {
    await switches.restore();
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  it("accepting a name creates the place and a visit, and the day view names the stop from the visit", async () => {
    const res = await accept("Hotel Kronelamm im Schwarzwald");
    expect(res.status).toBe(200);
    const places = await prisma.place.findMany({ where: { userId } });
    const visits = await prisma.placeVisit.findMany({ where: { userId } });
    expect(places).toHaveLength(1);
    expect(places[0]).toMatchObject({ name: "Hotel Kronelamm im Schwarzwald", visited: true });
    expect(visits).toHaveLength(1);
    expect(visits[0]).toMatchObject({
      placeId: places[0].id,
      writtenVia: "suggestion",
      provenance: "recorded",
      visitedPrecision: "minute",
    });
    expect(visits[0].visitedAtUtc?.getTime()).toBe(T0);
    // One source of truth: the visit, not a stored stop name.
    expect(await prisma.travTrackStopPlace.count({ where: { userId } })).toBe(0);
    expect(res.body.place).toMatchObject({
      name: "Hotel Kronelamm im Schwarzwald",
      source: "visit",
      placeVisitId: visits[0].id,
    });
    expect((await getDay()).body.stops[0].place).toMatchObject({ source: "visit" });
  });

  it("a second accept of the same stop is idempotent and reuses a nearby place of a similar name", async () => {
    await accept("Hotel Kronelamm im Schwarzwald");
    await accept("Hotel Kronelamm im Schwarzwald");
    expect(await prisma.place.count({ where: { userId } })).toBe(1);
    expect(await prisma.placeVisit.count({ where: { userId } })).toBe(1);
    // An own place of a similar name within 75 m is reused instead of a copy.
    await prisma.placeVisit.deleteMany({ where: { userId } });
    await prisma.place.updateMany({ where: { userId }, data: { name: "Kronelamm" } });
    await accept("Hotel Kronelamm");
    expect(await prisma.place.count({ where: { userId } })).toBe(1);
    expect(await prisma.placeVisit.count({ where: { userId } })).toBe(1);
  });

  it("a name stored by an earlier accept moves into the visit (retroactive accept)", async () => {
    await prisma.travTrackStopPlace.create({
      data: {
        userId,
        fromMs: BigInt(T0),
        untilMs: BigInt(T0 + 115 * MIN),
        name: "Hotel Kronelamm im Schwarzwald",
        lat: LAT0,
        lon: LON0,
      },
    });
    await accept("Hotel Kronelamm im Schwarzwald");
    expect(await prisma.travTrackStopPlace.count({ where: { userId } })).toBe(0);
    expect(await prisma.placeVisit.count({ where: { userId } })).toBe(1);
  });

  it("undo removes the visit and the place it made, and leaves an own place alone", async () => {
    await accept("Hotel Kronelamm im Schwarzwald");
    expect((await accept(null)).status).toBe(200);
    expect(await prisma.placeVisit.count({ where: { userId } })).toBe(0);
    expect(await prisma.place.count({ where: { userId } })).toBe(0);

    const own = await prisma.place.create({
      data: { userId, name: "Hotel Kronelamm", lat: LAT0, lon: LON0 },
    });
    await accept("Hotel Kronelamm im Schwarzwald");
    await accept(null);
    expect(await prisma.placeVisit.count({ where: { userId } })).toBe(0);
    expect(await prisma.place.findUnique({ where: { id: own.id } })).not.toBeNull();
  });

  it("accepting asks the plugins again with the chosen name, and a purpose lands on the visit", async () => {
    await prisma.suggestionPlugin.create({
      data: { userId, name: "Projekte", url: "https://plugin.example", secretEncrypted: "x" },
    });
    (askPlugins as jest.Mock).mockResolvedValue({
      answers: [
        {
          pluginId: "p",
          pluginName: "Projekte",
          distanceM: 0,
          suggestion: { name: "Kunde X", confidence: 0.9, purpose: "business" },
        },
      ],
    });
    await accept("Hotel Kronelamm im Schwarzwald");
    expect(askPlugins).toHaveBeenCalledTimes(1);
    const [, stop] = (askPlugins as jest.Mock).mock.calls[0];
    expect(stop).toMatchObject({
      lat: LAT0,
      lon: LON0,
      nearestPlace: { name: "Hotel Kronelamm im Schwarzwald" },
    });
    expect((await prisma.placeVisit.findFirstOrThrow({ where: { userId } })).purpose).toBe(
      "business"
    );
  });
});
