import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";
import { travTrackSwitches } from "../../services/travtrack/__tests__/switches";
import * as calendarSources from "../../services/calendar/sources";
import {
  clearCalendarEvidenceCache,
  startRefresh,
} from "../../services/tripSuggestions/calendarEvidenceCache";
import { uidHash } from "../../services/travtrack/visits/calendarMatch";
import { suggestTrips } from "../../services/locationEvidence/trips/suggest";
import {
  AWAY,
  HOME_PERIOD,
  NOW,
  makeDatedTrip,
  makeTripUser,
  resetTripUser,
  setHomes,
  HOME as HOME_POS,
  storeDay,
  storeSpan,
} from "../../services/locationEvidence/trips/__tests__/tripFixtures";

/**
 * Answering a trip question (TravTrack plan L4, through E4's protocol): a new
 * trip over the run's days, or an existing trip widened to hold them — each
 * re-checked against the history as it is now, published under the TravTrack
 * lock, idempotent through the entry the question names.
 */

const PREFIX = "location-suggestions-trip-";

// Business evidence is read from the calendar itself (a finding's stored copy is shrunk
// by the privacy trigger once answered), so the fixture serves one event under a rule.
jest.mock("../../services/calendar/sources", () => ({
  ...jest.requireActual("../../services/calendar/sources"),
  readSourceWindow: jest.fn(),
}));

beforeAll(() => {
  process.env.ENCRYPTION_KEY ??= "c".repeat(64);
});

describe("trip questions", () => {
  const switches = travTrackSwitches();
  let userId: string;
  let otherId: string;
  let cookie: string;

  const row = (id: string) => prisma.locationSuggestion.findUniqueOrThrow({ where: { id } });
  const accept = (id: string, body: object) =>
    request(app).post(`/api/v1/location-suggestions/${id}/accept`).set("Cookie", cookie).send(body);
  const reject = (id: string) =>
    request(app).post(`/api/v1/location-suggestions/${id}/reject`).set("Cookie", cookie).send({});
  /** Away on the 10th and 11th, then asked. */
  const question = async () => {
    await storeDay(userId, "2026-10-10", AWAY);
    await storeDay(userId, "2026-10-11", AWAY);
    await suggestTrips(userId, { nowMs: NOW });
    return (await prisma.locationSuggestion.findFirstOrThrow({ where: { userId, kind: "trip" } }))
      .id;
  };

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    userId = await makeTripUser(`${PREFIX}a`);
    otherId = await makeTripUser(`${PREFIX}b`);
    cookie = `auth_token=${generateToken(userId)}`;
  });

  beforeEach(async () => {
    await switches.set({ beta: true, config: true });
    await resetTripUser(userId);
    await prisma.userSettings.update({
      where: { userId },
      data: { locationProvider: "travtrack" },
    });
  });

  afterAll(async () => {
    await switches.restore();
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  it("lists the question with days, countries and km — no position, no key", async () => {
    const trip = await makeDatedTrip(userId, "2026-10-12", "2026-10-14", "München");
    const id = await question();
    const res = await request(app)
      .get("/api/v1/location-suggestions?status=pending")
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    const [item] = res.body.data;
    expect(item).toMatchObject({
      id,
      kind: "trip",
      algorithm: { name: "trip", version: 1 },
      explanation: { code: "trip.extend", params: { days: 2, tripId: trip.id } },
      trip: {
        fromDay: "2026-10-10",
        toDay: "2026-10-11",
        days: 2,
        countries: ["DE"],
        tripId: trip.id,
        tripName: "München",
        aggregated: false,
      },
    });
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(String(AWAY.lat));
    expect(text).not.toContain((await row(id)).evidenceKey);
    expect(text).not.toContain("awayDays");
  });

  it("accept create makes one trip, twice the same", async () => {
    const id = await question();
    const first = await accept(id, { action: "create", name: "München" });
    expect(first.status).toBe(200);
    expect(first.body.data.status).toBe("accepted");
    const stored = await row(id);
    expect(stored).toMatchObject({ status: "accepted", acceptedEntryKind: "trip" });
    const trip = await prisma.trip.findUniqueOrThrow({ where: { id: stored.acceptedEntryId! } });
    expect(trip).toMatchObject({ userId, name: "München", status: "completed" });
    expect(trip.startDay?.toISOString().slice(0, 10)).toBe("2026-10-10");
    expect(trip.endDay?.toISOString().slice(0, 10)).toBe("2026-10-11");

    const again = await accept(id, { action: "create", name: "Anders" });
    expect(again.status).toBe(200);
    expect(await prisma.trip.count({ where: { userId } })).toBe(1);
  });

  describe("by purpose (spec 2026-12-01)", () => {
    /** A visit finding on the 10th that a calendar event under a business rule matched. */
    const calendarVisit = async () => {
      const source = await prisma.calendarSource.create({
        data: { userId, label: "iCloud", kind: "caldav" },
      });
      await prisma.calendarRule.create({
        data: {
          userId,
          position: 0,
          kind: "calendar",
          sourceId: source.id,
          collection: "Arbeit",
          purpose: "business",
        },
      });
      jest.mocked(calendarSources.readSourceWindow).mockResolvedValue({
        events: [
          {
            uid: "cal-1",
            title: "WAR: Musterfirma",
            location: null,
            startMs: Date.UTC(2026, 9, 10, 8),
            endMs: Date.UTC(2026, 9, 10, 10),
            allDay: false,
            startDay: null,
            endDay: null,
            collection: { href: "https://c.example/Arbeit/", name: "Arbeit" },
          },
        ],
      } as never);
      clearCalendarEvidenceCache();
      await startRefresh(userId, { fromDay: "2026-10-10", toDay: "2026-10-11" });
      return prisma.dawarichStay.create({
        data: {
          userId,
          fingerprint: `${PREFIX}cal`,
          sourceStartAt: new Date("2026-10-10T08:00:00Z"),
          sourceEndAt: new Date("2026-10-10T10:00:00Z"),
          sourceLat: AWAY.lat,
          sourceLon: AWAY.lon,
          startAt: new Date("2026-10-10T08:00:00Z"),
          endAt: new Date("2026-10-10T10:00:00Z"),
          lat: AWAY.lat,
          lon: AWAY.lon,
          zone: "Europe/Berlin",
          pointCount: 10,
          name: "Musterfirma",
          provider: "travtrack",
          evidence: {
            calendar: {
              title: "WAR: Musterfirma",
              rule: { id: "r", kind: "keyword", purpose: "business" },
              uidHash: uidHash(userId, "cal-1"),
            },
            suggestedPurpose: "business",
            suggestedPurposeFrom: "calendar",
          },
        },
      });
    };
    const createdTrip = async (id: string) =>
      prisma.trip.findUniqueOrThrow({ where: { id: (await row(id)).acceptedEntryId! } });

    afterEach(async () => {
      await prisma.dawarichStay.deleteMany({ where: { userId } });
      await prisma.calendarSource.deleteMany({ where: { userId } });
      clearCalendarEvidenceCache();
    });

    it("an evidenced business question is created as a business trip", async () => {
      await prisma.userSettings.update({
        where: { userId },
        data: {
          tripSuggestionPurposes: {
            business: { enabled: true, requireEvidence: true },
            private: { enabled: false },
          },
        },
      });
      await calendarVisit();
      const id = await question();
      const listed = await request(app)
        .get("/api/v1/location-suggestions?status=pending")
        .set("Cookie", cookie);
      expect(listed.body.data[0].trip.purpose).toMatchObject({
        purpose: "business",
        evidence: { calendar: 1, plugin: 0 },
        customers: ["Musterfirma"],
      });
      expect((await accept(id, { action: "create", name: "Dienstreise" })).status).toBe(200);
      expect((await createdTrip(id)).category).toBe("business");
    });

    it("a question with no business evidence presets no category", async () => {
      const id = await question();
      expect((await accept(id, { action: "create", name: "München" })).status).toBe(200);
      expect((await createdTrip(id)).category).toBeNull();
    });
  });

  it("two concurrent accepts make one trip", async () => {
    const id = await question();
    const answers = await Promise.all([
      accept(id, { action: "create", name: "München" }),
      accept(id, { action: "create", name: "München" }),
    ]);
    // The second either replays the first or is told to retry: never a second trip.
    for (const a of answers) expect([200, 409]).toContain(a.status);
    expect(answers.some((a) => a.status === 200)).toBe(true);
    expect(await prisma.trip.count({ where: { userId } })).toBe(1);
  });

  it("accept extend widens only the dates", async () => {
    const trip = await makeDatedTrip(userId, "2026-10-12", "2026-10-14", "München");
    await prisma.trip.update({
      where: { id: trip.id },
      data: { endZone: "Europe/Berlin", notes: "Oktoberfest", countries: ["DE"] },
    });
    const id = await question();
    const res = await accept(id, { action: "extend", tripId: trip.id });
    expect(res.status).toBe(200);
    const after = await prisma.trip.findUniqueOrThrow({ where: { id: trip.id } });
    expect(after.startDay?.toISOString().slice(0, 10)).toBe("2026-10-10");
    expect(after.startDate?.toISOString()).toBe("2026-10-10T00:00:00.000Z");
    // The end the run does not move keeps its day and its zone; nothing else changes.
    expect(after.endDay?.toISOString().slice(0, 10)).toBe("2026-10-14");
    expect(after.endZone).toBe("Europe/Berlin");
    expect(after).toMatchObject({ name: "München", notes: "Oktoberfest", countries: ["DE"] });
    expect((await row(id)).acceptedEntryId).toBe(trip.id);
  });

  it("another account's trip is refused, and the question stays", async () => {
    const theirs = await makeDatedTrip(otherId, "2026-10-12", "2026-10-14");
    const id = await question();
    const res = await accept(id, { action: "extend", tripId: theirs.id });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_FAILED");
    expect((await row(id)).status).toBe("pending");
    await prisma.trip.delete({ where: { id: theirs.id } });
  });

  it("a body of another kind is refused", async () => {
    const id = await question();
    expect((await accept(id, { verdict: "visited" })).status).toBe(400);
    expect((await accept(id, { action: "create", name: "  " })).status).toBe(400);
    expect((await row(id)).status).toBe("pending");
  });

  it("a rejected run is not asked again", async () => {
    const id = await question();
    const res = await reject(id);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("rejected");
    await suggestTrips(userId, { nowMs: NOW });
    expect(await prisma.locationSuggestion.count({ where: { userId, kind: "trip" } })).toBe(1);
  });

  it("TravTrack off → accept 403 and the question stays; reject still works", async () => {
    const id = await question();
    await switches.set({ beta: true, config: false });
    const res = await accept(id, { action: "create", name: "München" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("TRAVTRACK_DISABLED");
    expect((await row(id)).status).toBe("pending");
    expect(await prisma.trip.count({ where: { userId } })).toBe(0);
    expect((await reject(id)).status).toBe(200);
  });

  it("away days that no longer hold → 409 EVIDENCE_INVALIDATED, committed", async () => {
    const id = await question();
    // The user now says they lived in Munich then: those days were at home.
    await setHomes(userId, [{ ...HOME_PERIOD, residence: { name: "München", ...AWAY } }]);
    const res = await accept(id, { action: "create", name: "München" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("EVIDENCE_INVALIDATED");
    expect((await row(id)).status).toBe("invalidated");
    expect(await prisma.trip.count({ where: { userId } })).toBe(0);
  });

  it("a day that no longer holds is never applied: the trip gets only the span valid now", async () => {
    for (const d of ["2026-10-10", "2026-10-11", "2026-10-12", "2026-10-13", "2026-10-14"]) {
      await storeDay(userId, d, AWAY);
    }
    await suggestTrips(userId, { nowMs: NOW });
    const id = (
      await prisma.locationSuggestion.findFirstOrThrow({ where: { userId, kind: "trip" } })
    ).id;
    // A residence correction: from the 14th the user lived in Munich, so that day was home.
    await setHomes(userId, [
      { ...HOME_PERIOD, toDate: "2026-10-14" },
      { ...HOME_PERIOD, fromDate: "2026-10-14", residence: { name: "München", ...AWAY } },
    ]);
    const res = await accept(id, { action: "create", name: "München" });
    expect(res.status).toBe(200);
    const trip = await prisma.trip.findUniqueOrThrow({
      where: { id: (await row(id)).acceptedEntryId! },
    });
    expect(trip.startDay?.toISOString().slice(0, 10)).toBe("2026-10-10");
    expect(trip.endDay?.toISOString().slice(0, 10)).toBe("2026-10-13");
    // The answer names the span it applied.
    expect(res.body.data.trip).toMatchObject({ fromDay: "2026-10-10", toDay: "2026-10-13" });
    expect(res.body.data.explanation).toMatchObject({ params: { days: 4 } });
  });

  it("a departure evening that no longer holds is not applied", async () => {
    // Left Frankfurt on the evening of the 9th: that day joins the trip by its away night.
    await storeDay(userId, "2026-10-09", HOME_POS);
    await storeSpan(
      userId,
      Date.parse("2026-10-09T21:10:00Z"),
      Date.parse("2026-10-09T21:50:00Z"),
      AWAY
    );
    const id = await question();
    expect((await row(id)).evidence).toMatchObject({ fromDay: "2026-10-09" });
    // The evening's fixes go (straight from the table: a removal through
    // TravTrack would take the whole question with it, E5).
    await prisma.travTrackPoint.deleteMany({
      where: {
        userId,
        t: { gte: new Date("2026-10-09T21:00:00Z"), lt: new Date("2026-10-09T22:00:00Z") },
      },
    });
    const res = await accept(id, { action: "create", name: "München" });
    expect(res.status).toBe(200);
    const trip = await prisma.trip.findUniqueOrThrow({
      where: { id: (await row(id)).acceptedEntryId! },
    });
    expect(trip.startDay?.toISOString().slice(0, 10)).toBe("2026-10-10");
  });

  it("no confirmed residence at accept → unverifiable, the question stays open", async () => {
    const id = await question();
    await setHomes(userId, [{ ...HOME_PERIOD, residenceConfirmed: false }]);
    const res = await accept(id, { action: "create", name: "München" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("EVIDENCE_UNVERIFIABLE");
    expect((await row(id)).status).toBe("pending");
  });

  it("deleting the run's points removes the open question", async () => {
    const id = await question();
    const res = await request(app)
      .delete("/api/v1/travtrack/points?fromDay=2026-10-10&toDay=2026-10-11")
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(await prisma.locationSuggestion.findUnique({ where: { id } })).toBeNull();
    expect((await accept(id, { action: "create", name: "München" })).status).toBe(404);
  });

  it("another account's question is not found", async () => {
    const id = await question();
    const res = await request(app)
      .post(`/api/v1/location-suggestions/${id}/accept`)
      .set("Cookie", `auth_token=${generateToken(otherId)}`)
      .send({ action: "create", name: "x" });
    expect(res.status).toBe(404);
  });
});
