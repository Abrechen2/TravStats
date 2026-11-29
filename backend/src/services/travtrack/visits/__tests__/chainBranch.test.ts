import { prisma } from "../../../../db";
import { setLocationProvider } from "../../../locationProvider/provider";
import type { StayIdentityView } from "../../../dawarich/stays/identityCombine";
import { setListRule, undoAutoAccepted } from "../../../places/brandRules";
import { markTravTrackDaysDirty } from "../../dirtyDays";
import { makeUser, storePoint, wipeTravTrack } from "../../__tests__/fixtures";
import { travTrackSwitches } from "../../__tests__/switches";
import { clearChainMemory, namesBrand } from "../chainBranch";
import { clearVisitRetry, projectVisitSuggestions, type VisitProjectionDeps } from "../project";
import type { VisitResolution } from "../resolve";

jest.mock("../../../../utils/achievements", () => ({
  recheckAchievements: jest.fn(async () => {}),
}));
jest.mock("../../../places/addressBackfill", () => ({
  completePlaceAddress: jest.fn(async () => {}),
}));

/**
 * The Völs replay (prod 2026-11-26): 38 minutes at a McDonald's that was not among the owner's
 * places, his list "McDonald" following the chain with auto-accept on. The stay scan had written a
 * nameless plain finding, so the visit projection read the stop as known; the venue layer
 * (Overpass) timed out. Nothing was created. Now the geocoder's POIs name the branch.
 */
const PREFIX = "travtrack-chain-branch-";
const DAY = "2026-11-26";
const NOW = new Date("2026-11-27T00:00:00Z");
const MIN = 60_000;
const FROM = Date.parse(`${DAY}T13:28:00Z`);
const VOELS = { lat: 47.2573, lon: 11.3233 };
const BRANCH = { lat: 47.2572, lon: 11.3234 };
const MCD = { brandWikidataId: "Q38076", brandName: "McDonald's" };
const SETTINGS = {
  minDwellMinutes: 5,
  maxDwellMinutes: 60,
  maxDistanceM: 100,
  autoAcceptDistanceM: 60,
  autoAccept: true,
};

/** Overpass down, Photon up: the geocoder still lists the restaurant beside the stop. */
const geocoderView = (name = "McDonald's"): StayIdentityView => ({
  probable: null,
  address: { address: "Bahnhofstraße 1", city: "Völs", country: "Österreich" },
  geocoder: "ok",
  candidates: [
    {
      name,
      type: "fast_food",
      address: "Bahnhofstraße 1",
      city: "Völs",
      ...BRANCH,
      distanceM: 13,
      photoCount: null,
      osmRef: "node/4711",
    },
  ],
  candidatesState: "ok",
  venues: { state: "timeout", resolved: null },
  photos: { state: "off", count: 0, cities: [], truncated: false },
});

describe("chain branches from POI data (the Völs replay)", () => {
  const switches = travTrackSwitches();
  let userId: string;
  let listId: string;
  const identity = jest.fn(async () => geocoderView());
  const resolveStop = jest.fn<Promise<VisitResolution>, [unknown, boolean]>();
  const deps = (): VisitProjectionDeps => ({
    now: NOW,
    resolveStop: resolveStop as VisitProjectionDeps["resolveStop"],
    resolve: {
      identity: identity as unknown as NonNullable<VisitProjectionDeps["resolve"]>["identity"],
    },
  });
  const stand = async (minutes: number) => {
    for (let i = 0; i <= minutes; i++) await storePoint(userId, { t: FROM + i * MIN, ...VOELS });
  };
  const run = async () => {
    await prisma.$transaction((tx) => markTravTrackDaysDirty(tx, userId, [DAY]));
    return projectVisitSuggestions(userId, deps());
  };
  /** What the stay scan wrote at 18:15: a nameless plain finding, no place, no venue. */
  const plainFinding = (minutes: number) =>
    prisma.dawarichStay.create({
      data: {
        userId,
        fingerprint: `plain-${FROM}`,
        sourceStartAt: new Date(FROM),
        sourceEndAt: new Date(FROM + minutes * MIN),
        sourceLat: VOELS.lat,
        sourceLon: VOELS.lon,
        startAt: new Date(FROM),
        endAt: new Date(FROM + minutes * MIN),
        lat: VOELS.lat,
        lon: VOELS.lon,
        zone: "Europe/Vienna",
        pointCount: minutes,
        evidence: { source: "travtrack", explanation: { code: "stay.dwell", params: {} } },
        provider: "travtrack",
      },
    });

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY ??= "c".repeat(64);
    userId = await makeUser(`${PREFIX}a`);
    await prisma.userSettings.create({
      data: { userId, data: {}, enabledDomains: ["poi"], locationProvider: "travtrack" },
    });
    await prisma.dawarichStayScan.create({ data: { userId, enabled: true } });
  });
  afterAll(async () => {
    await switches.restore();
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  });
  beforeEach(async () => {
    await switches.set({ beta: true, config: true });
    await setLocationProvider(userId, "travtrack");
    await prisma.userSettings.update({
      where: { userId },
      data: { enabledDomains: ["poi"], staySuggestionsEnabled: true, data: {} },
    });
    await prisma.dawarichStay.deleteMany({ where: { userId } });
    await prisma.placeList.deleteMany({ where: { userId } });
    await prisma.placeVisit.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
    await prisma.travTrackPrivacyZone.deleteMany({ where: { userId } });
    await wipeTravTrack([userId]);
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
    clearVisitRetry();
    clearChainMemory();
    identity.mockClear();
    identity.mockImplementation(async () => geocoderView());
    resolveStop.mockReset();
    resolveStop.mockResolvedValue({ kind: "failed", reason: "venues" });
    listId = (await prisma.placeList.create({ data: { userId, name: "McDonald", icon: "🍔" } })).id;
    // The list's existing branches are restaurants: the new one takes that category.
    const known = await prisma.place.create({
      data: { userId, name: "McDonald's Bad Tölz", lat: 47.76, lon: 11.56, category: "restaurant" },
    });
    await prisma.placeListEntry.create({ data: { listId, placeId: known.id } });
    await setListRule(userId, listId, [MCD], SETTINGS);
  });

  it("creates the place, the visit and the list entry for the Völs stop the stay scan had left nameless", async () => {
    await stand(38);
    const plain = await plainFinding(38);
    const r = await run();
    expect(r.autoAccepted).toBe(1);
    const row = await prisma.dawarichStay.findUniqueOrThrow({ where: { id: plain.id } });
    expect(row.status).toBe("accepted");
    expect(row.evidence).toMatchObject({ brandMatches: [{ listId, auto: true }] });
    const place = await prisma.place.findUniqueOrThrow({ where: { id: row.placeId! } });
    expect(place).toMatchObject({
      name: "McDonald's Völs",
      category: "restaurant",
      createdBy: "brandRule",
      brandWikidataId: "Q38076",
      externalRef: "osm:node/4711",
    });
    const visit = await prisma.placeVisit.findUniqueOrThrow({ where: { id: row.visitId! } });
    expect(visit.createdBy).toBe("brandRule");
    expect(visit.visitedAtUtc?.toISOString()).toBe(new Date(FROM).toISOString());
    expect(row.zone).toBe("Europe/Vienna");
    const entry = await prisma.placeListEntry.findUniqueOrThrow({
      where: { listId_placeId: { listId, placeId: place.id } },
    });
    expect(entry.createdBy).toBe("brandRule");
    // Undoable like every automatic entry: visit, entry and the place it made are gone again.
    const undone = await undoAutoAccepted(userId, row.id);
    expect(undone).toMatchObject({ removedVisit: true, removedEntries: 1, removedPlace: true });
  });

  it("names a branch for a fresh stop whose venue lookup failed", async () => {
    await stand(38);
    const r = await run();
    expect(r.autoAccepted).toBe(1);
    const [row] = await prisma.dawarichStay.findMany({ where: { userId } });
    expect(row).toMatchObject({ status: "accepted", name: "McDonald's Völs" });
  });

  it("matches the POI by its name, never a lookalike", () => {
    expect(namesBrand("McDonald's Völs", "McDonald's")).toBe(true);
    expect(namesBrand("McDonalds", "McDonald's")).toBe(true);
    expect(namesBrand("McCafé", "McDonald's")).toBe(false);
    expect(namesBrand("Old McDonald's Farm", "McDonald's")).toBe(false);
  });

  it("offers a suggestion instead when the list does not auto-accept", async () => {
    await setListRule(userId, listId, [MCD], { ...SETTINGS, autoAccept: false });
    await stand(38);
    const r = await run();
    expect(r.autoAccepted).toBe(0);
    const [row] = await prisma.dawarichStay.findMany({ where: { userId } });
    expect(row).toMatchObject({ status: "pending", name: "McDonald's Völs", placeId: null });
    expect(row.evidence).toMatchObject({ brandMatches: [{ listId, auto: false }] });
    expect(await prisma.place.count({ where: { userId, name: "McDonald's Völs" } })).toBe(0);
  });

  it("asks nothing for a stop under ten minutes", async () => {
    await stand(8);
    await run();
    expect(identity).not.toHaveBeenCalled();
    expect(await prisma.place.count({ where: { userId, name: "McDonald's Völs" } })).toBe(0);
  });

  it("never offers a branch inside a privacy zone, though the stop stood outside it", async () => {
    const inside = { lat: VOELS.lat + 0.0005, lon: VOELS.lon };
    identity.mockImplementation(async () => {
      const view = geocoderView();
      return { ...view, candidates: [{ ...view.candidates[0], ...inside, distanceM: 55 }] };
    });
    await prisma.travTrackPrivacyZone.create({
      data: { userId, name: "Freunde", ...inside, radiusM: 25 },
    });
    await stand(38);
    await run();
    expect(await prisma.place.count({ where: { userId, name: "McDonald's Völs" } })).toBe(0);
    await prisma.travTrackPrivacyZone.deleteMany({ where: { userId } });
  });

  it("keeps the day open when the geocoder is down, so the nameless stop is asked again", async () => {
    identity.mockImplementation(async () => ({ ...geocoderView(), candidatesState: "degraded" }));
    await stand(38);
    const plain = await plainFinding(38);
    await run();
    expect((await prisma.dawarichStay.findUniqueOrThrow({ where: { id: plain.id } })).status).toBe(
      "pending"
    );
    const day = await prisma.travTrackDirtyDay.findFirstOrThrow({
      where: { userId, day: new Date(`${DAY}T00:00:00Z`) },
    });
    expect(day.done & 8).toBe(0);
  });

  it("leaves a stop alone that a visit of the day already holds", async () => {
    const own = await prisma.place.create({
      data: { userId, name: "Imbiss", ...BRANCH, category: "restaurant" },
    });
    await prisma.placeVisit.create({
      data: {
        userId,
        placeId: own.id,
        visitedAt: new Date(`${DAY}T00:00:00Z`),
        visitedPrecision: "day",
      },
    });
    await stand(38);
    await plainFinding(38);
    await run();
    expect(await prisma.place.count({ where: { userId, name: "McDonald's Völs" } })).toBe(0);
  });

  it("leaves a stop alone at a lodging named after the branch, though its pin sits 2 km off (the stay-name rule)", async () => {
    const lodging = await prisma.lodging.create({
      data: { userId, name: "Rasthaus McDonald's Völs", lat: BRANCH.lat + 0.018, lon: BRANCH.lon },
    });
    await prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId: lodging.id,
        checkInDate: new Date(`${DAY}T00:00:00Z`),
        checkOutDate: new Date("2026-11-27T00:00:00Z"),
        status: "completed",
      },
    });
    try {
      await stand(38);
      await plainFinding(38);
      await run();
      expect(await prisma.place.count({ where: { userId, name: "McDonald's Völs" } })).toBe(0);
    } finally {
      await prisma.lodgingStay.deleteMany({ where: { userId } });
      await prisma.lodging.deleteMany({ where: { userId } });
    }
  });
});
