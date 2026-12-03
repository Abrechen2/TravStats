import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";
import type { TripSuggestion } from "../../services/tripSuggestions/types";
import { uidHash } from "../../services/travtrack/visits/calendarMatch";
import {
  clearCalendarEvidenceCache,
  settleCalendarRefresh,
} from "../../services/tripSuggestions/calendarEvidenceCache";
import type { CalendarEvent } from "../../services/calendar/icsParse";

let mockEvents: CalendarEvent[] = [];
jest.mock("../../services/calendar/sources", () => ({
  ...jest.requireActual("../../services/calendar/sources"),
  readSourceWindow: jest.fn(async () => ({ events: mockEvents })),
}));

/**
 * Trip suggestions by purpose (spec 2026-12-01) against a real database: the
 * per-purpose switches, the `hidden` counts, calendar-backed business cards with
 * their name, and accepting one as a business trip.
 */

const SONTHOFEN = { lat: 47.5146, lon: 10.2817 };
const ON = { business: { enabled: true, requireEvidence: false }, private: { enabled: true } };
const OWNER = { business: { enabled: true, requireEvidence: true }, private: { enabled: false } };

describe("trip suggestions by purpose", () => {
  const stamp = Date.now();
  let userId: string;
  let cookie: string;

  const setPurposes = (value: object | null) =>
    prisma.userSettings.update({
      where: { userId },
      data: { tripSuggestionPurposes: value ?? undefined },
    });

  /** Two hotel nights in Sonthofen, 2025-05-03 to 05-05: one new-trip candidate. */
  const seedWeek = async () => {
    const lodging = await prisma.lodging.create({
      data: { userId, name: "Hotel Allgäu", city: "Sonthofen", ...SONTHOFEN },
    });
    await prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId: lodging.id,
        checkIn: new Date("2025-05-03T00:00:00Z"),
        checkOut: new Date("2025-05-05T00:00:00Z"),
      },
    });
    const visitPlace = await prisma.place.create({
      data: { userId, name: "Bergbahn", city: "Sonthofen", ...SONTHOFEN, visited: true },
    });
    await prisma.placeVisit.create({
      data: { userId, placeId: visitPlace.id, visitedAt: new Date("2025-05-04T00:00:00Z") },
    });
  };

  /** A visit finding a calendar event under a business rule matched ("WAR: Musterfirma"). */
  const seedCalendarVisit = async (rulePurpose: "business" | null) => {
    const customer = await prisma.place.create({
      data: { userId, name: "Musterfirma", city: "Sonthofen", ...SONTHOFEN },
    });
    await prisma.dawarichStay.create({
      data: {
        userId,
        fingerprint: `fp-${stamp}-${rulePurpose}`,
        sourceStartAt: new Date("2025-05-04T08:00:00Z"),
        sourceEndAt: new Date("2025-05-04T10:00:00Z"),
        sourceLat: SONTHOFEN.lat,
        sourceLon: SONTHOFEN.lon,
        startAt: new Date("2025-05-04T08:00:00Z"),
        endAt: new Date("2025-05-04T10:00:00Z"),
        lat: SONTHOFEN.lat,
        lon: SONTHOFEN.lon,
        zone: "Europe/Berlin",
        pointCount: 10,
        placeId: customer.id,
        name: "Musterfirma",
        provider: "travtrack",
        evidence: {
          kind: "stay",
          // As the shrink trigger leaves an answered finding: source, keyed UID and span only.
          calendar: { sourceId: "s", uidHash: uidHash(userId, "evt-1") },
        },
      },
    });
  };

  /** The calendar itself holds the event; a rule decides whether it is business. */
  const seedCalendarRule = async (purpose: "business" | null) => {
    const source = await prisma.calendarSource.create({
      data: { userId, label: "Arbeit", kind: "ics" },
    });
    if (purpose)
      await prisma.calendarRule.create({
        data: { userId, position: 0, kind: "keyword", token: "WAR", purpose, sourceId: source.id },
      });
    mockEvents = [
      {
        uid: "evt-1",
        title: "WAR: Musterfirma",
        location: null,
        startMs: Date.parse("2025-05-04T08:00:00Z"),
        endMs: Date.parse("2025-05-04T10:00:00Z"),
        allDay: false,
        startDay: null,
        endDay: null,
      },
    ];
  };

  const list = async () => {
    if (mockEvents.length) {
      // The first read starts the background refresh and answers unknown; the next sees it.
      await request(app).get("/api/v1/trip-suggestions").set("Cookie", cookie);
      await settleCalendarRefresh(userId);
    }
    const res = await request(app).get("/api/v1/trip-suggestions").set("Cookie", cookie);
    expect(res.status).toBe(200);
    return res.body.data as {
      suggestions: TripSuggestion[];
      hidden?: { business: number; private: number; noEvidence: number };
      workSetup: {
        calendarBusinessRule: boolean;
        plugin: boolean;
        calendarUnavailable: string | null;
      };
    };
  };
  const count = async () => {
    const res = await request(app).get("/api/v1/trip-suggestions/count").set("Cookie", cookie);
    return res.body.data as { count: number; hidden?: Record<string, number> };
  };
  const newTrips = (s: TripSuggestion[]) => s.filter((p) => p.kind === "new_trip");

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { username: `ts-purpose-${stamp}`, passwordHash: "x" },
    });
    userId = user.id;
    cookie = `auth_token=${generateToken(userId)}`;
    // A new account: the purposes column is left NULL.
    await prisma.userSettings.create({
      data: {
        userId,
        enabledDomains: ["flight", "lodging", "poi"],
        data: { homeAirportHistory: [{ iata: "MUC", fromDate: "2000-01-01", toDate: null }] },
      },
    });
  });

  beforeEach(async () => {
    clearCalendarEvidenceCache();
    mockEvents = [];
    await prisma.calendarSource.deleteMany({ where: { userId } });
    await prisma.dawarichStay.deleteMany({ where: { userId } });
    await prisma.tripSuggestionDecision.deleteMany({ where: { userId } });
    await prisma.placeVisit.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
    await prisma.lodgingStay.deleteMany({ where: { userId } });
    await prisma.lodging.deleteMany({ where: { userId } });
    await prisma.trip.deleteMany({ where: { userId } });
    await setPurposes(null);
    await seedWeek();
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("a new account sees none, and the hidden card is counted", async () => {
    const data = await list();
    expect(newTrips(data.suggestions)).toEqual([]);
    expect(data.hidden).toEqual({ business: 0, private: 1, noEvidence: 0 });
    expect(await count()).toEqual({ count: 0, hidden: { business: 0, private: 1, noEvidence: 0 } });
  });

  it("both purposes on (a migrated account) shows the week as before", async () => {
    await setPurposes(ON);
    const data = await list();
    expect(newTrips(data.suggestions)).toHaveLength(1);
    expect(newTrips(data.suggestions)[0].name).toBeUndefined();
    expect(data.hidden).toEqual({ business: 0, private: 0, noEvidence: 0 });
  });

  it("an event without a rule backs nothing: the owner's settings show no card", async () => {
    await setPurposes(OWNER);
    await seedCalendarVisit(null);
    await seedCalendarRule(null);
    const data = await list();
    expect(newTrips(data.suggestions)).toEqual([]);
    expect(data.hidden?.private).toBe(1);
  });

  it("a calendar event under a business rule makes a named business card, accepted as business", async () => {
    await setPurposes(OWNER);
    await seedCalendarVisit("business");
    await seedCalendarRule("business");
    const [card] = newTrips((await list()).suggestions);
    expect(card).toMatchObject({
      name: "Dienstreise Sonthofen: WAR",
      evidence: { calendar: 1, plugin: 0 },
      visitTypes: ["WAR"],
      customers: ["Musterfirma"],
    });
    // The hotel and the place visit carry no purpose: an anchor that is not business.
    expect(card.mixed).toBe(true);
    expect(card.purpose).toBeUndefined();

    const res = await request(app)
      .post(`/api/v1/trip-suggestions/${encodeURIComponent(card.id)}/accept`)
      .set("Cookie", cookie)
      .send({})
      .expect(200);
    const trip = await prisma.trip.findUniqueOrThrow({ where: { id: res.body.data.tripId } });
    expect(trip.name).toBe("Dienstreise Sonthofen: WAR");
  });

  it("an all-business week with evidence is accepted with category business", async () => {
    await setPurposes(OWNER);
    await seedCalendarVisit("business");
    await seedCalendarRule("business");
    await prisma.lodgingStay.updateMany({ where: { userId }, data: { purpose: "business" } });
    await prisma.placeVisit.updateMany({ where: { userId }, data: { purpose: "business" } });
    const [card] = newTrips((await list()).suggestions);
    expect(card.purpose).toBe("business");
    const res = await request(app)
      .post(`/api/v1/trip-suggestions/${encodeURIComponent(card.id)}/accept`)
      .set("Cookie", cookie)
      .send({})
      .expect(200);
    const trip = await prisma.trip.findUniqueOrThrow({ where: { id: res.body.data.tripId } });
    expect(trip.category).toBe("business");
  });

  it("a hidden card can be neither accepted nor dismissed", async () => {
    await setPurposes(ON);
    const [card] = newTrips((await list()).suggestions);
    await setPurposes(OWNER);
    await request(app)
      .post(`/api/v1/trip-suggestions/${encodeURIComponent(card.id)}/dismiss`)
      .set("Cookie", cookie)
      .expect(409);
  });
});
