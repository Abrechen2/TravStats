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
import { reverseGeocodeDetailed } from "../../services/geo/nominatim";
import { reversePlacesDetailed } from "../../services/geo/photon";
import { travTrackSwitches } from "../../services/travtrack/__tests__/switches";
import { makeUser, storePoint, wipeTravTrack } from "../../services/travtrack/__tests__/fixtures";
import { generateToken } from "../../utils/jwt";

/**
 * A stop the owner holds a place visit for shows that place (prod, 01.12.2026, rc.59: two
 * suggestions accepted in the inbox, "McDonald's Merklingen" and "Kloster Maulbronn", and the
 * day view still asked to pick a place for both stops). The visits were stored to the minute,
 * seconds before each stop's first fix, and no `travtrack_stop_places` row existed.
 */

const PREFIX = "travtrack-stopvisits-";
const MIN = 60_000;
const DAY_START = Date.parse("2026-11-30T23:00:00Z"); // 1 Dec 00:00 in Berlin
const T0 = DAY_START + 9 * 60 * MIN + 35 * MIN + 33_000; // 09:35:33 local, as on prod
const LAT0 = 49.00176;
const LON0 = 8.81396;
const M = 111_195;

describe("TravTrack — stops named by an existing place visit", () => {
  const switches = travTrackSwitches();
  let userId: string;
  let cookie: string;

  const getDay = () =>
    request(app).get("/api/v1/travtrack/day").query({ date: "2026-12-01" }).set("Cookie", cookie);

  const stand = async (fromMin: number, toMin: number) => {
    for (let m = fromMin; m <= toMin; m += 5) {
      await storePoint(userId, {
        t: T0 + m * MIN,
        lat: LAT0,
        lon: LON0,
        accuracyM: 5,
        motion: "stationary",
      });
    }
  };

  const visitAt = async (
    atMs: number,
    over: { dLatM?: number; precision?: string; name?: string } = {}
  ) => {
    const place = await prisma.place.create({
      data: {
        userId,
        name: over.name ?? "Kloster Maulbronn",
        lat: LAT0 - (over.dLatM ?? 170) / M,
        lon: LON0,
      },
    });
    const visit = await prisma.placeVisit.create({
      data: {
        userId,
        placeId: place.id,
        visitedAt: new Date(atMs + 60 * MIN),
        visitedAtUtc: new Date(atMs),
        visitedPrecision: over.precision ?? "minute",
        visitedZone: "Europe/Berlin",
        writtenVia: "suggestion",
        suggestionRef: "7cfd55d3f2cf6830d48c9c6953c30a88",
      },
    });
    return { place, visit };
  };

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
    await prisma.userSettings.deleteMany({ where: { userId } });
    await prisma.userSettings.create({
      data: { userId, data: { display: { timezone: "Europe/Berlin" } } },
    });
    clearStayIdentityCache();
    (reversePlacesDetailed as jest.Mock).mockResolvedValue({ results: [], degraded: false });
    (reverseGeocodeDetailed as jest.Mock).mockResolvedValue({ parts: null, degraded: false });
  });

  afterAll(async () => {
    await switches.restore();
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  it("a stop with an overlapping suggestion-created visit is resolved to that place, not 'needs choosing'", async () => {
    await stand(0, 115);
    // Stored to the minute: 33 s before the stop's first fix.
    const { place, visit } = await visitAt(T0 - 33_000);
    const before = await prisma.placeVisit.count({ where: { userId } });
    const { stops } = (await getDay()).body;
    expect(stops).toHaveLength(1);
    expect(stops[0].place).toMatchObject({
      name: "Kloster Maulbronn",
      source: "visit",
      placeId: place.id,
      placeVisitId: visit.id,
    });
    // Display only: reading the day writes no visit and no stop name.
    expect(await prisma.placeVisit.count({ where: { userId } })).toBe(before);
    expect(await prisma.travTrackStopPlace.count({ where: { userId } })).toBe(0);
  });

  const acceptedStay = (visitId: string, fingerprint: string) =>
    prisma.dawarichStay.create({
      data: {
        userId,
        provider: "travtrack",
        status: "accepted",
        fingerprint,
        sourceStartAt: new Date(T0),
        sourceEndAt: new Date(T0 + 115 * MIN),
        sourceLat: LAT0,
        sourceLon: LON0,
        startAt: new Date(T0),
        endAt: new Date(T0 + 115 * MIN),
        lat: LAT0,
        lon: LON0,
        zone: "Europe/Berlin",
        pointCount: 24,
        evidence: {},
        visitId,
      },
    });

  it("the visit an accepted stay wrote names its stop even when the visit is dated days away", async () => {
    await stand(0, 115);
    const { visit } = await visitAt(T0 - 3 * 24 * 60 * MIN, { name: "McDonald's Merklingen" });
    await acceptedStay(visit.id, "stopvisits-1");
    const { stops } = (await getDay()).body;
    expect(stops[0].stayRef).toMatchObject({ status: "accepted" });
    expect(stops[0].place).toMatchObject({
      name: "McDonald's Merklingen",
      source: "visit",
      placeVisitId: visit.id,
    });
  });

  it("an accepted stay's visit far from the stop does not name it", async () => {
    await stand(0, 115);
    const { visit } = await visitAt(T0 + 10 * MIN, { dLatM: 3000, name: "Elsewhere" });
    await acceptedStay(visit.id, "stopvisits-2");
    const { stops } = (await getDay()).body;
    expect(stops[0].place).toBeNull();
  });

  it("a visit known only to the day, or one far from the stop, names nothing", async () => {
    await stand(0, 115);
    await visitAt(T0 + 10 * MIN, { precision: "day" });
    await visitAt(T0 + 20 * MIN, { dLatM: 3000, name: "Elsewhere" });
    const { stops } = (await getDay()).body;
    expect(stops[0].place).toBeNull();
  });

  it("a name the owner accepted for the stop outranks a visit", async () => {
    await stand(0, 115);
    await visitAt(T0 + 10 * MIN);
    await prisma.travTrackStopPlace.create({
      data: {
        userId,
        fromMs: BigInt(T0),
        untilMs: BigInt(T0 + 115 * MIN),
        name: "Klosterhof",
        lat: LAT0,
        lon: LON0,
      },
    });
    const { stops } = (await getDay()).body;
    expect(stops[0].place).toMatchObject({ name: "Klosterhof", source: "accepted" });
  });
});
