import { prisma } from "../../../../db";
import { setLocationProvider } from "../../../locationProvider/provider";
import { stayReviewSchema } from "../../../../schemas/dawarichStays";
import { acceptStay } from "../../../dawarich/stays/review";
import { encryptApiKey } from "../../../../utils/encryption";
import { clearPluginInFlight } from "../../../plugins/ask";
import { markTravTrackDaysDirty } from "../../dirtyDays";
import { makeUser, storePoint, wipeTravTrack } from "../../__tests__/fixtures";
import { travTrackSwitches } from "../../__tests__/switches";
import { clearVisitRetry, projectVisitSuggestions, type VisitProjectionDeps } from "../project";
import type { VisitResolution } from "../resolve";
import type { FetchLike } from "../../../egress/boundedFetch";
import { learnChargingKind, learnedConfidence } from "../learnedKind";

jest.mock("../../../../utils/achievements", () => ({
  recheckAchievements: jest.fn(async () => {}),
}));
jest.mock("../../../places/addressBackfill", () => ({
  completePlaceAddress: jest.fn(async () => {}),
}));

/**
 * "Wahrscheinlich Laden" (owner 2026-12-09): a stop of at most 40 minutes at a place the owner
 * has confirmed as charging before is suggested as charging, learned from his own confirmations
 * only. Evidence day: a 21-minute stop at a public fast charger was offered only the plugin
 * customer 117 m away, which he accepted.
 */
const PREFIX = "travtrack-charging-kind-";
const DAY = "2026-11-10";
const NOW = new Date("2026-11-12T00:00:00Z");
const MIN = 60_000;
const FROM = Date.parse(`${DAY}T10:00:00Z`);
const AT = { lat: 47.8767, lon: 11.7315 };
const none: VisitResolution = { kind: "none", why: "noVenue" };
const customer = {
  name: "Santo",
  lat: AT.lat + 0.001,
  lon: AT.lon,
  externalRef: "s1",
  confidence: 0.61,
};

describe("charging learned from the owner's own confirmations", () => {
  const switches = travTrackSwitches();
  let userId: string;
  let pluginId: string;
  const resolveStop = jest.fn<Promise<VisitResolution>, [unknown, boolean]>();
  const fetchImpl: FetchLike = async () =>
    new Response(JSON.stringify({ version: 1, suggestions: [customer] }), { status: 200 });
  const deps: VisitProjectionDeps = {
    now: NOW,
    resolveStop: resolveStop as VisitProjectionDeps["resolveStop"],
    plugins: { fetch: fetchImpl },
  };
  const rows = () => prisma.dawarichStay.findMany({ where: { userId } });

  async function confirmedCharger(at = AT, stopKind: string | null = "charging") {
    const place = await prisma.place.create({
      data: {
        userId,
        name: "Fastned Holzkirchen",
        lat: at.lat,
        lon: at.lon,
        category: "service_area",
      },
    });
    await prisma.placeVisit.create({
      data: { userId, placeId: place.id, visitedAt: new Date("2026-10-01T09:00:00Z"), stopKind },
    });
    return place;
  }
  async function stopOf(minutes: number) {
    for (let i = 0; i <= minutes; i++) await storePoint(userId, { t: FROM + i * MIN, ...AT });
    await prisma.$transaction((tx) => markTravTrackDaysDirty(tx, userId, [DAY]));
  }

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
      data: { enabledDomains: ["poi"], staySuggestionsEnabled: true },
    });
    await prisma.dawarichStay.deleteMany({ where: { userId } });
    await prisma.placeVisit.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
    await prisma.suggestionPlugin.deleteMany({ where: { userId } });
    await wipeTravTrack([userId]);
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
    pluginId = (
      await prisma.suggestionPlugin.create({
        data: {
          userId,
          name: "Kunden",
          url: "https://plugin.example.com/hook",
          secretEncrypted: encryptApiKey("secret")!,
        },
      })
    ).id;
    resolveStop.mockReset();
    resolveStop.mockResolvedValue(none);
    clearVisitRetry();
    clearPluginInFlight();
  });

  it("offers charging at a place confirmed as charging before, the plugin customer stays an alternative", async () => {
    const charger = await confirmedCharger();
    await stopOf(21);
    await projectVisitSuggestions(userId, deps);
    const [row] = await rows();
    expect(row.evidence).toMatchObject({
      learnedKind: {
        kind: "charging",
        count: 1,
        confidence: 0.7,
        place: { id: charger.id, name: "Fastned Holzkirchen" },
      },
      plugins: [{ pluginId, name: "Santo", confidence: 0.61 }],
    });
  });

  it("a stop with no venue is named by the confirmed charger, not by the plugin customer (codex review)", async () => {
    const charger = await confirmedCharger();
    await stopOf(21);
    await projectVisitSuggestions(userId, deps);
    const [row] = await rows();
    expect(row).toMatchObject({ name: "Fastned Holzkirchen", placeId: charger.id });
    expect(row.evidence).toMatchObject({ createdFrom: "learned" });
  });

  it("learns nothing from a visit the owner never confirmed as charging", async () => {
    await confirmedCharger(AT, null);
    await stopOf(21);
    await projectVisitSuggestions(userId, deps);
    const [row] = await rows();
    expect(row.evidence).not.toHaveProperty("learnedKind");
  });

  it("does not call a long stop charging", async () => {
    await confirmedCharger();
    await stopOf(55);
    await projectVisitSuggestions(userId, deps);
    const [row] = await rows();
    expect(row.evidence).not.toHaveProperty("learnedKind");
  });

  it("ignores a confirmed charger beyond the stay radius, and ranks the one with more confirmations", async () => {
    const far = await confirmedCharger({ lat: AT.lat + 0.01, lon: AT.lon });
    const stop = { fromMs: FROM, untilMs: FROM + 20 * MIN, ...AT };
    expect(await learnChargingKind(userId, stop)).toBeNull();
    const near = await confirmedCharger({ lat: AT.lat + 0.0005, lon: AT.lon });
    await prisma.placeVisit.create({
      data: {
        userId,
        placeId: near.id,
        visitedAt: new Date("2026-10-02T09:00:00Z"),
        stopKind: "charging",
      },
    });
    const got = await learnChargingKind(userId, stop);
    expect(got).toMatchObject({ count: 2, place: { id: near.id } });
    expect(got?.place.id).not.toBe(far.id);
    expect(learnedConfidence(2)).toBeGreaterThan(learnedConfidence(1));
    expect(learnedConfidence(1000)).toBeLessThanOrEqual(0.95);
  });

  it("an accept with stopKind charging confirms the visit as charging, undo of the stop keeps nothing else", async () => {
    await stopOf(21);
    await projectVisitSuggestions(userId, deps);
    const [row] = await rows();
    const base = {
      placeId: null,
      tripId: null,
      name: "Fastned Holzkirchen",
      lat: AT.lat,
      lon: AT.lon,
      startAt: { local: "2026-11-10T10:00" },
      endAt: { local: "2026-11-10T10:21" },
    };
    await acceptStay(userId, row.id, stayReviewSchema.parse({ ...base, stopKind: "charging" }));
    const visit = await prisma.placeVisit.findFirstOrThrow({ where: { userId } });
    expect(visit.stopKind).toBe("charging");
    // The next stop there is now learned.
    expect(
      await learnChargingKind(userId, {
        fromMs: FROM + 86_400_000,
        untilMs: FROM + 86_400_000 + 20 * MIN,
        ...AT,
      })
    ).toMatchObject({ count: 1, place: { name: "Fastned Holzkirchen" } });
  });

  it("an accept that does not mention the kind leaves it unset", async () => {
    await stopOf(21);
    await projectVisitSuggestions(userId, deps);
    const [row] = await rows();
    await acceptStay(
      userId,
      row.id,
      stayReviewSchema.parse({
        placeId: null,
        tripId: null,
        name: "Santo",
        lat: AT.lat,
        lon: AT.lon,
        startAt: { local: "2026-11-10T10:00" },
        endAt: { local: "2026-11-10T10:21" },
      })
    );
    expect((await prisma.placeVisit.findFirstOrThrow({ where: { userId } })).stopKind).toBeNull();
  });
});
