import request from "supertest";
import app from "../../../../index";
import { generateToken } from "../../../../utils/jwt";
import { prisma } from "../../../../db";
import { setLocationProvider } from "../../../locationProvider/provider";
import { acceptStay, rejectStay } from "../../../dawarich/stays/review";
import { stayReviewSchema } from "../../../../schemas/dawarichStays";
import { markTravTrackDaysDirty } from "../../dirtyDays";
import { makeUser, storePoint, wipeTravTrack } from "../../__tests__/fixtures";
import { travTrackSwitches } from "../../__tests__/switches";
import { clearVisitRetry, projectVisitSuggestions, type VisitProjectionDeps } from "../project";
import type { VisitResolution } from "../resolve";
import { clearCalendarGeocodeCache, type CalendarDay } from "../calendarMatch";
import { clearCalendarRecheckMemory } from "../calendarRecheck";
import { recheckFinding } from "../../../locationEvidence/recheck";

jest.mock("../../../../utils/achievements", () => ({
  recheckAchievements: jest.fn(async () => {}),
}));
jest.mock("../../../places/addressBackfill", () => ({
  completePlaceAddress: jest.fn(async () => {}),
}));

/**
 * Two stays at one door with the phone silent between them, one calendar event over both (prod,
 * 2026-12-09, shape only — names and coordinates are invented). Owner decision: ONE visit, both
 * findings readable beneath it, the silence assumed, undoable.
 */
const PREFIX = "travtrack-visit-eventmerge-";
const DAY = "2026-11-10";
const NOW = new Date("2026-11-11T00:00:00Z");
const MIN = 60_000;
const at = (hhmm: string) => Date.parse(`${DAY}T${hhmm}:00Z`);
const AT = { lat: 48.1, lon: 11.6 };
const FAR = { lat: 48.12, lon: 11.6 };
const venue: VisitResolution = {
  kind: "pick",
  lookedUp: true,
  lookup: { geocoder: "ok", venues: "ok" },
  pick: {
    source: "osm",
    name: "Noodlebar Musterstadt",
    lat: AT.lat + 0.0001,
    lon: AT.lon,
    placeId: null,
    osmRef: "way/9",
    type: "restaurant",
    category: "restaurant",
    isArea: true,
    resolved: "contains",
    distanceM: 12,
    brand: null,
    alternatives: [],
  },
};

describe("one calendar event over two stays at one place", () => {
  const switches = travTrackSwitches();
  let userId: string;
  let sourceId: string;
  const resolveStop = jest.fn<Promise<VisitResolution>, [unknown, boolean]>();
  const read = jest.fn<Promise<CalendarDay>, [string, { fromMs: number; untilMs: number }]>();
  const deps: VisitProjectionDeps = {
    now: NOW,
    resolveStop: resolveStop as VisitProjectionDeps["resolveStop"],
    calendar: { read },
  };
  const event = (uid: string, from: string, until: string) => ({
    sourceId,
    sourceLabel: "Arbeit",
    event: {
      uid,
      title: "Schulung Noodlebar Musterstadt",
      location: "Beispielweg 15, 12345 Musterstadt",
      startMs: at(from),
      endMs: at(until),
      allDay: false,
      startDay: null,
      endDay: null,
    },
  });
  const calendar = (...events: ReturnType<typeof event>[]): CalendarDay => ({ failed: 0, events });
  const all = () =>
    prisma.dawarichStay.findMany({ where: { userId }, orderBy: { startAt: "asc" } });
  const byStatus = async (status: string) => (await all()).filter((r) => r.status === status);
  const stand = async (from: string, until: string, where = AT) => {
    for (let t = at(from); t <= at(until); t += MIN) await storePoint(userId, { t, ...where });
  };
  const run = async () => {
    await prisma.$transaction((tx) => markTravTrackDaysDirty(tx, userId, [DAY]));
    return projectVisitSuggestions(userId, deps);
  };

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
    clearCalendarGeocodeCache();
    clearCalendarRecheckMemory();
    clearVisitRetry();
    await prisma.placeVisit.deleteMany({ where: { userId } });
    await prisma.dawarichStay.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
    await prisma.calendarSource.deleteMany({ where: { userId } });
    await wipeTravTrack([userId]);
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
    sourceId = (
      await prisma.calendarSource.create({
        data: { userId, label: "Arbeit", kind: "ics", icsHost: "calendar.example.com" },
      })
    ).id;
    resolveStop.mockReset();
    resolveStop.mockResolvedValue(venue);
    read.mockReset();
    read.mockResolvedValue(calendar(event("u1", "08:30", "13:30")));
    await stand("09:00", "09:49");
  });

  /**
   * The state prod was in: both stays already answered as findings of their own (made while only
   * their own fixes were known), and the day now reads as ONE stop across the silence, so no run
   * grows either of them. B is a copy of A's row moved to 11:57-13:13, 30 m away.
   */
  const bothFindings = async (laterEvent?: ReturnType<typeof event>, nameOfB?: string) => {
    await run();
    const [a] = await byStatus("pending");
    const [from, until] = [new Date(at("11:57")), new Date(at("13:13"))];
    const minutes = 76;
    await prisma.dawarichStay.create({
      data: {
        ...a,
        id: undefined,
        ...(nameOfB ? { name: nameOfB } : {}),
        fingerprint: "seeded-b",
        evidenceKey: "seeded-b",
        sourceStartAt: from,
        sourceEndAt: until,
        startAt: from,
        endAt: until,
        sourceLat: a.sourceLat + 0.00027,
        evidence: {
          ...(a.evidence as object),
          visit: {
            ...(a.evidence as { visit: object }).visit,
            durationMs: minutes * MIN,
            observedMs: minutes * MIN,
            inferredMs: 0,
          },
        },
      },
    });
    await stand("11:57", "13:13");
    // An event of its own the day's second look finds (the longer finding is the one re-asked).
    if (laterEvent) read.mockResolvedValue(calendar(laterEvent));
    await run();
  };

  it("offers ONE open visit for both stays, the silence assumed, both findings kept beneath it", async () => {
    await bothFindings();
    const open = await byStatus("pending");
    expect(open).toHaveLength(1);
    expect(open[0].sourceStartAt.toISOString()).toBe(`${DAY}T09:00:00.000Z`);
    expect(open[0].sourceEndAt.toISOString()).toBe(`${DAY}T13:13:00.000Z`);
    const ev = open[0].evidence as {
      visit: { observedMs: number; inferredMs: number; durationMs: number; parts: unknown[] };
      supersededFindingIds: string[];
      uncertainties: string[];
    };
    expect(ev.visit.parts).toHaveLength(2);
    // 49 + 76 minutes seen, the 128 minutes between them assumed
    expect(ev.visit.observedMs).toBe((49 + 76) * MIN);
    expect(ev.visit.inferredMs).toBe(ev.visit.durationMs - (49 + 76) * MIN);
    expect(ev.uncertainties).toContain("stopInferred");
    const parts = await byStatus("superseded");
    expect(parts.map((p) => p.id).sort()).toEqual([...ev.supersededFindingIds].sort());
  });

  it("is idempotent: a second run adds nothing", async () => {
    await bothFindings();
    const before = (await all()).map((r) => r.id).sort();
    await run();
    expect((await all()).map((r) => r.id).sort()).toEqual(before);
    expect(await byStatus("pending")).toHaveLength(1);
  });

  it("undo: rejecting the merged visit restores both findings, and they are not merged again", async () => {
    await bothFindings();
    const [merged] = await byStatus("pending");
    await rejectStay(userId, merged.id);
    expect(await byStatus("pending")).toHaveLength(2);
    await run();
    expect(await byStatus("pending")).toHaveLength(2);
    expect(await byStatus("rejected")).toHaveLength(1);
  });

  it("accepting makes one visit and links both findings to it", async () => {
    await bothFindings();
    const [merged] = await byStatus("pending");
    await acceptStay(
      userId,
      merged.id,
      stayReviewSchema.parse({
        placeId: null,
        tripId: null,
        name: merged.name,
        lat: merged.lat,
        lon: merged.lon,
        startAt: { local: "2026-11-10T09:00" },
        endAt: { local: "2026-11-10T13:13" },
      })
    );
    const visits = await prisma.placeVisit.findMany({ where: { userId } });
    expect(visits).toHaveLength(1);
    const parts = await byStatus("superseded");
    expect(parts).toHaveLength(2);
    expect(parts.every((p) => p.visitId === visits[0].id)).toBe(true);
  });

  it("deleting the accepted merged visit hands both findings back as open ones", async () => {
    await bothFindings();
    const [merged] = await byStatus("pending");
    await acceptStay(
      userId,
      merged.id,
      stayReviewSchema.parse({
        placeId: null,
        tripId: null,
        name: merged.name,
        lat: merged.lat,
        lon: merged.lon,
        startAt: { local: "2026-11-10T09:00" },
        endAt: { local: "2026-11-10T13:13" },
      })
    );
    const [visit] = await prisma.placeVisit.findMany({ where: { userId } });
    const res = await request(app)
      .delete(`/api/v1/places/visits/${visit.id}`)
      .set("Cookie", `auth_token=${generateToken(userId)}`);
    expect(res.status).toBe(200);
    const open = await byStatus("pending");
    expect(open).toHaveLength(2);
    expect(open.every((r) => r.visitId === null)).toBe(true);
    // The accepted merged finding stays as the record: the pair is not merged again.
    await run();
    expect(await byStatus("pending")).toHaveLength(2);
    expect(await byStatus("superseded")).toHaveLength(0);
  });

  it("keeps two visits when a fix in the silence leaves the area", async () => {
    await storePoint(userId, { t: at("10:30"), ...FAR });
    await bothFindings();
    expect(await byStatus("pending")).toHaveLength(2);
    expect(await byStatus("superseded")).toHaveLength(0);
  });

  it("keeps two visits when the event ends before the second stay", async () => {
    read.mockResolvedValue(calendar(event("u1", "08:30", "10:00")));
    await bothFindings();
    expect(await byStatus("pending")).toHaveLength(2);
  });

  it("keeps two visits when two different events cover them", async () => {
    await bothFindings(event("u2", "08:30", "13:30"));
    expect(await byStatus("pending")).toHaveLength(2);
    expect(await byStatus("superseded")).toHaveLength(0);
  });

  it("keeps two visits when the second stay is another venue under the same event", async () => {
    await bothFindings(undefined, "Kiosk Nebenan");
    expect(await byStatus("pending")).toHaveLength(2);
    expect(await byStatus("superseded")).toHaveLength(0);
  });

  it("does not hold on accept when a fix in the silence has since left the place", async () => {
    await prisma.travTrackDeletedRange.create({
      data: { userId, fromAt: new Date(at("10:00")), toAt: new Date(at("10:01")) },
    });
    await storePoint(userId, { t: at("10:30"), ...FAR });
    await stand("11:57", "13:13");
    const part = (from: string, until: string) => ({
      startAt: new Date(at(from)).toISOString(),
      endAt: new Date(at(until)).toISOString(),
    });
    const outcome = await recheckFinding(userId, {
      sourceStartAt: new Date(at("09:00")),
      sourceEndAt: new Date(at("13:13")),
      sourceLat: AT.lat,
      sourceLon: AT.lon,
      evidence: { visit: { parts: [part("09:00", "09:49"), part("11:57", "13:13")] } },
    });
    expect(outcome.outcome).toBe("invalidated");
  });

  it("a merged finding still holds on accept when the day reads as two stops (each part is checked, not the silence)", async () => {
    // A deleted stretch between the stays keeps the derivation from bridging them.
    await prisma.travTrackDeletedRange.create({
      data: { userId, fromAt: new Date(at("10:30")), toAt: new Date(at("10:31")) },
    });
    await stand("11:57", "13:13");
    const part = (from: string, until: string) => ({
      startAt: new Date(at(from)).toISOString(),
      endAt: new Date(at(until)).toISOString(),
    });
    const row = {
      sourceStartAt: new Date(at("09:00")),
      sourceEndAt: new Date(at("13:13")),
      sourceLat: AT.lat,
      sourceLon: AT.lon,
      evidence: { visit: { parts: [part("09:00", "09:49"), part("11:57", "13:13")] } },
    };
    expect((await recheckFinding(userId, row)).outcome).toBe("holds");
    // Without parts the same window is judged as one stop: 125 of 253 minutes is not enough.
    expect((await recheckFinding(userId, { ...row, evidence: { visit: {} } })).outcome).toBe(
      "invalidated"
    );
  });
});
