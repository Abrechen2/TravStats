import { prisma } from "../../../../db";
import { setLocationProvider } from "../../../locationProvider/provider";
import { markTravTrackDaysDirty } from "../../dirtyDays";
import { makeUser, storePoint, wipeTravTrack } from "../../__tests__/fixtures";
import { travTrackSwitches } from "../../__tests__/switches";
import { clearVisitRetry, projectVisitSuggestions, type VisitProjectionDeps } from "../project";
import type { VisitResolution } from "../resolve";
import { clearCalendarGeocodeCache, type CalendarDay } from "../calendarMatch";
import { clearCalendarRecheckMemory } from "../calendarRecheck";

jest.mock("../../../../utils/achievements", () => ({
  recheckAchievements: jest.fn(async () => {}),
}));
jest.mock("../../../places/addressBackfill", () => ({
  completePlaceAddress: jest.fn(async () => {}),
}));

/**
 * An event's date is reliable, its time is not (owner, 2026-12-08, Santo Holzkirchen): the stop
 * stood 19:00-19:40 local, the event was entered for the morning — or entered a day late.
 */
const PREFIX = "travtrack-visit-calendar-sameday-";
const DAY = "2026-11-10";
const NOW = new Date("2026-11-11T00:00:00Z");
const MIN = 60_000;
const FROM = Date.parse(`${DAY}T10:00:00Z`);
const AT = { lat: 37.5665, lon: 126.978 };
const VENUE_NAME = "Santo, Holzkirchen";
const venue: VisitResolution = {
  kind: "pick",
  lookedUp: true,
  lookup: { geocoder: "ok", venues: "ok" },
  pick: {
    source: "osm",
    name: VENUE_NAME,
    lat: AT.lat + 0.0001,
    lon: AT.lon,
    placeId: null,
    osmRef: "way/9",
    type: "office",
    category: "other",
    isArea: true,
    resolved: "contains",
    distanceM: 12,
    brand: null,
    alternatives: [],
  },
};

describe("a calendar event on the stop's day", () => {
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
  const event = (title: string, startIso: string, location: string | null, uid = title) => ({
    sourceId,
    sourceLabel: "Arbeit",
    event: {
      uid,
      title,
      location,
      startMs: Date.parse(startIso),
      endMs: Date.parse(startIso) + 60 * MIN,
      allDay: false,
      startDay: null,
      endDay: null,
    },
  });
  const calendar = (...events: ReturnType<typeof event>[]): CalendarDay => ({ failed: 0, events });
  const row = async () => (await prisma.dawarichStay.findMany({ where: { userId } }))[0];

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
    for (let i = 0; i <= 40; i++) await storePoint(userId, { t: FROM + i * MIN, ...AT });
    await prisma.$transaction((tx) => markTravTrackDaysDirty(tx, userId, [DAY]));
  });

  it("matches by the title naming the venue although the clock is nine hours off", async () => {
    read.mockResolvedValue(calendar(event("Kundenbesuch Santo", `${DAY}T00:30:00Z`, null)));
    await projectVisitSuggestions(userId, deps);
    expect((await row()).evidence).toMatchObject({
      calendar: { match: "placeName", timeMatch: "sameDay", title: "Kundenbesuch Santo" },
    });
  });

  it("reads the calendar for every day of a run that covers several", async () => {
    await prisma.$transaction((tx) =>
      markTravTrackDaysDirty(tx, userId, ["2026-11-08", "2026-11-09"])
    );
    // Like a real source: only what lies in the asked window comes back.
    const held = event("Kundenbesuch Santo", `${DAY}T10:00:00Z`, null);
    read.mockImplementation(async (_userId, { fromMs, untilMs }) =>
      held.event.startMs < untilMs && held.event.endMs > fromMs ? calendar(held) : calendar()
    );
    await projectVisitSuggestions(userId, deps);
    expect((await row()).evidence).toMatchObject({ calendar: { title: "Kundenbesuch Santo" } });
  });

  it("a title naming the venue also counts when the clock fits", async () => {
    read.mockResolvedValue(calendar(event("Kundenbesuch Santo", `${DAY}T10:00:00Z`, null)));
    await projectVisitSuggestions(userId, deps);
    expect((await row()).evidence).toMatchObject({
      calendar: { match: "placeName", timeMatch: "overlap" },
    });
  });

  it("an appointment first read as context-only is upgraded when it comes to name the venue", async () => {
    read.mockResolvedValue(calendar(event("Kundenbesuch", `${DAY}T10:00:00Z`, "Kunde", "u1")));
    await projectVisitSuggestions(userId, deps);
    expect((await row()).evidence).toMatchObject({ calendar: { match: "context" } });
    read.mockResolvedValue(calendar(event("Kundenbesuch", `${DAY}T10:00:00Z`, "Santo", "u1")));
    await projectVisitSuggestions(userId, deps);
    expect((await row()).evidence).toMatchObject({ calendar: { match: "placeName" } });
  });

  it("matches by the location naming the venue", async () => {
    read.mockResolvedValue(
      calendar(event("Termin", `${DAY}T00:30:00Z`, "Santo GmbH, Industriestr. 3, Holzkirchen"))
    );
    await projectVisitSuggestions(userId, deps);
    expect((await row()).evidence).toMatchObject({ calendar: { timeMatch: "sameDay" } });
  });

  it("leaves a same-day event that names no place, and an event of the next local day", async () => {
    read.mockResolvedValue(
      calendar(
        event("Zahnarzt", `${DAY}T00:30:00Z`, "Praxis"),
        // 01:00 on the 11th in Seoul, although still the 10th in UTC
        event("Santo Nachbesprechung", `${DAY}T16:00:00Z`, null)
      )
    );
    await projectVisitSuggestions(userId, deps);
    expect((await row()).evidence).not.toHaveProperty("calendar");
  });

  it("matches an event entered after its day was marked done (late-added)", async () => {
    read.mockResolvedValue(calendar());
    await projectVisitSuggestions(userId, deps);
    expect((await row()).evidence).not.toHaveProperty("calendar");
    // Nothing marks the day dirty again: the calendar alone changed.
    read.mockResolvedValue(calendar(event("Kundenbesuch Santo", `${DAY}T00:30:00Z`, null)));
    await projectVisitSuggestions(userId, deps);
    expect((await row()).evidence).toMatchObject({ calendar: { timeMatch: "sameDay" } });
  });

  it("does not read the day again while the calendar is unchanged", async () => {
    read.mockResolvedValue(calendar(event("Zahnarzt", `${DAY}T00:30:00Z`, "Praxis")));
    await projectVisitSuggestions(userId, deps);
    await projectVisitSuggestions(userId, deps); // digest recorded, may reopen once
    const asked = resolveStop.mock.calls.length;
    const reads = read.mock.calls.length;
    const r = await projectVisitSuggestions(userId, deps);
    expect(r.days).toBe(0);
    expect(resolveStop.mock.calls.length).toBe(asked);
    expect(read.mock.calls.length - reads).toBe(1); // only the recheck's own look
  });

  it("a calendar that fails to read reopens nothing", async () => {
    read.mockResolvedValue(calendar(event("Kundenbesuch Santo", `${DAY}T00:30:00Z`, null)));
    await projectVisitSuggestions(userId, deps);
    await prisma.dawarichStay.updateMany({ where: { userId }, data: { evidence: {} } });
    clearCalendarRecheckMemory();
    read.mockResolvedValue({ failed: 1, events: [] });
    const r = await projectVisitSuggestions(userId, deps);
    expect(r.days).toBe(0);
  });
});
