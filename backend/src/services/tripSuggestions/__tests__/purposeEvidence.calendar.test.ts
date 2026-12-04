import { prisma } from "../../../db";
import {
  clearCalendarEvidenceCache,
  invalidateCalendarEvidence,
  readCalendarDisplay,
  readCalendarEvidence,
  settleCalendarRefresh,
  startRefresh,
} from "../calendarEvidenceCache";
import * as sources from "../../calendar/sources";
import { loadPurposeEvidence, businessSourceOf } from "../purposeEvidence";
import type { CalendarEvent } from "../../calendar/icsParse";
import { withCalendarDays } from "../calendarDays";
import type { TripSuggestion } from "../types";

/**
 * Business evidence from the calendar comes from the events themselves, not from a visit
 * finding's stored copy: the `dawarich_stays_shrink_calendar` trigger strips the rule and
 * the suggested purpose from every answered finding (privacy, 2026-11-23).
 */

let mockEvents: CalendarEvent[] = [];
let mockFail = false;
jest.mock("../../calendar/sources", () => ({
  ...jest.requireActual("../../calendar/sources"),
  readSourceWindow: jest.fn(async () => {
    if (mockFail) throw new Error("unreachable");
    return { events: mockEvents };
  }),
}));

const RANGE = { fromDay: "2026-11-10", toDay: "2026-11-12" };
const event = (uid: string, title: string, collection: string): CalendarEvent => ({
  uid,
  title,
  location: null,
  startMs: Date.UTC(2026, 10, 10, 8),
  endMs: Date.UTC(2026, 10, 10, 9),
  allDay: false,
  startDay: null,
  endDay: null,
  collection: { href: `https://c.example/${collection}/`, name: collection },
});

async function setup(status?: string) {
  const user = await prisma.user.create({
    data: { username: `tevid-${Date.now()}-${Math.random()}`, passwordHash: "x" },
  });
  const source = await prisma.calendarSource.create({
    data: { userId: user.id, label: "iCloud", kind: "caldav" },
  });
  await prisma.calendarRule.createMany({
    data: [
      {
        userId: user.id,
        position: 0,
        kind: "calendar",
        sourceId: source.id,
        collection: "Arbeit",
        purpose: "business",
      },
      {
        userId: user.id,
        position: 1,
        kind: "calendar",
        sourceId: source.id,
        collection: "Privat",
        purpose: "private",
      },
    ],
  });
  if (status) {
    // The finding the event matched, as the shrink trigger leaves it once answered.
    await prisma.dawarichStay.create({
      data: {
        userId: user.id,
        fingerprint: "fp",
        sourceStartAt: new Date("2026-11-10T08:00:00Z"),
        sourceEndAt: new Date("2026-11-10T09:00:00Z"),
        sourceLat: 48,
        sourceLon: 10,
        status,
        startAt: new Date("2026-11-10T08:00:00Z"),
        endAt: new Date("2026-11-10T09:00:00Z"),
        lat: 48,
        lon: 10,
        zone: "Europe/Berlin",
        pointCount: 3,
        evidence: { calendar: { rule: { id: "r", kind: "calendar", purpose: "business" } } },
      },
    });
  }
  return user;
}

/** Warms the cache the way the background refresh does, then reads like a request. */
async function warmThenLoad(userId: string) {
  await startRefresh(userId, RANGE);
  return loadPurposeEvidence(userId, RANGE);
}

beforeEach(() => {
  clearCalendarEvidenceCache();
  mockFail = false;
  jest.mocked(sources.readSourceWindow).mockClear();
});

afterEach(async () => {
  await prisma.user.deleteMany({ where: { username: { startsWith: "tevid-" } } });
});

describe("purpose evidence from the calendar", () => {
  it.each(["accepted", "rejected"])(
    "a business-collection event backs a trip although its %s finding was shrunk of the rule",
    async (status) => {
      const user = await setup(status);
      mockEvents = [event("u1", "Kunde", "Arbeit")];
      const stay = await prisma.dawarichStay.findFirstOrThrow({ where: { userId: user.id } });
      // The trigger really did strip the rule: the finding alone is no evidence.
      expect(JSON.stringify(stay.evidence)).not.toContain("business");
      expect(businessSourceOf(stay.evidence)).toBeNull();
      const { evidence } = await warmThenLoad(user.id);
      expect(evidence).toHaveLength(1);
      expect(evidence[0]).toMatchObject({ source: "calendar", day: "2026-11-10" });
    }
  );

  it("a business-collection event backs a trip with no finding at all", async () => {
    const user = await setup();
    mockEvents = [event("u2", "Kunde", "Arbeit")];
    expect((await warmThenLoad(user.id)).evidence).toHaveLength(1);
  });

  it("a private-collection event gives no evidence", async () => {
    const user = await setup("accepted");
    mockEvents = [event("u3", "Zahnarzt", "Privat")];
    expect((await warmThenLoad(user.id)).evidence).toEqual([]);
  });

  it("no candidate range reads no calendar", async () => {
    const user = await setup();
    mockEvents = [event("u4", "Kunde", "Arbeit")];
    expect((await loadPurposeEvidence(user.id)).evidence).toEqual([]);
  });

  it("the request path never waits for the calendar: a cold cache answers unknown (pending) at once", async () => {
    const user = await setup();
    mockEvents = [event("u5", "Kunde", "Arbeit")];
    const cold = await loadPurposeEvidence(user.id, RANGE);
    expect(cold.evidence).toEqual([]);
    expect(cold.calendarUnavailable).toBe("pending");
    // the read runs in the background and the next request sees it
    await startRefresh(user.id, RANGE);
    const warm = await loadPurposeEvidence(user.id, RANGE);
    expect(warm.evidence).toHaveLength(1);
    expect(warm.calendarUnavailable).toBeNull();
    // a warm, fresh cache is read again without another calendar read
    jest.mocked(sources.readSourceWindow).mockClear();
    await loadPurposeEvidence(user.id, RANGE);
    expect(sources.readSourceWindow).not.toHaveBeenCalled();
  });

  it("a failed calendar read is reported as readFailed, not as no evidence", async () => {
    const user = await setup();
    mockFail = true;
    const { evidence, calendarUnavailable } = await warmThenLoad(user.id);
    expect(evidence).toEqual([]);
    expect(calendarUnavailable).toBe("readFailed");
  });

  it("an all-day event over three days backs all three days, counted as one event", async () => {
    const user = await setup();
    mockEvents = [
      {
        ...event("u6", "Messe", "Arbeit"),
        allDay: true,
        startDay: "2026-11-10",
        endDay: "2026-11-13",
        startMs: Date.UTC(2026, 10, 10),
        endMs: Date.UTC(2026, 10, 13),
      },
    ];
    const { evidence } = await warmThenLoad(user.id);
    expect(evidence.map((e) => e.day).sort()).toEqual(["2026-11-10", "2026-11-11", "2026-11-12"]);
    expect(new Set(evidence.map((e) => e.eventId)).size).toBe(1);
  });

  it("a source or rule change drops the cached evidence, and a refresh that started before it is not stored", async () => {
    const user = await setup();
    mockEvents = [event("u9", "Kunde", "Arbeit")];
    await startRefresh(user.id, RANGE);
    expect((await readCalendarEvidence(user.id, RANGE)).events).toHaveLength(1);
    invalidateCalendarEvidence(user.id);
    const after = await readCalendarEvidence(user.id, RANGE);
    expect(after).toEqual({ events: [], unavailable: "pending" });
    await settleCalendarRefresh(user.id);

    clearCalendarEvidenceCache();
    const stale = startRefresh(user.id, RANGE);
    invalidateCalendarEvidence(user.id);
    await stale;
    expect((await readCalendarEvidence(user.id, RANGE)).unavailable).toBe("pending");
    await settleCalendarRefresh(user.id);
  });

  it("the calendar strip reads business titles from the cache only: none while cold, never a private event", async () => {
    const user = await setup();
    mockEvents = [event("u9", "Wartung Kunde A", "Arbeit"), event("u10", "Zahnarzt", "Privat")];
    const card = {
      id: "c",
      kind: "assign",
      startDay: "2026-11-10",
      endDay: "2026-11-11",
      nights: 1,
      planned: false,
      destination: null,
      signals: [],
      zoneUnknown: 0,
      members: [],
      evidence: { calendar: 1, plugin: 0 },
    } as TripSuggestion;
    // Cold cache: no strip, and nothing read on the request path.
    expect(readCalendarDisplay(user.id, RANGE)).toBeNull();
    expect((await withCalendarDays(user.id, [card]))[0].calendarDays).toBeUndefined();
    expect(sources.readSourceWindow).not.toHaveBeenCalled();

    await startRefresh(user.id, RANGE);
    const [withStrip] = await withCalendarDays(user.id, [card]);
    const titles = (withStrip.calendarDays ?? []).flatMap((d) => d.events.map((e) => e.title));
    expect(titles).toEqual(["Wartung Kunde A"]);
    expect(withStrip.calendarDays?.map((d) => d.day)).toEqual([
      "2026-11-09",
      "2026-11-10",
      "2026-11-11",
      "2026-11-12",
    ]);
  });
});
