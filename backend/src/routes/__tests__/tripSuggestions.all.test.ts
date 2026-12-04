import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";
import { addDays, todayIn } from "../../services/tripSuggestions/time";
import type { TripSuggestion } from "../../services/tripSuggestions/types";

/**
 * "Alle anzeigen" and the older-links noise rule (owner 2026-12-05): the inbox showed "3 von 32",
 * and "Alle verwerfen" acted on the three shown. `?all=1` lists the whole set, a place-only link
 * to a trip that ended over a year ago leaves the open cards (and the badge) but stays listed
 * there, and a bulk rejection of the whole set can be taken back.
 */

const FLORENCE = { lat: 43.7765, lon: 11.2479 };

describe("/api/v1/trip-suggestions?all=1", () => {
  const stamp = Date.now();
  let userId: string;
  let cookie: string;

  const list = async (all = false) => {
    const res = await request(app)
      .get(`/api/v1/trip-suggestions${all ? "?all=1" : ""}`)
      .set("Cookie", cookie)
      .expect(200);
    return res.body.data as { suggestions: TripSuggestion[]; total: number; older: number };
  };
  const count = async () =>
    (await request(app).get("/api/v1/trip-suggestions/count").set("Cookie", cookie).expect(200))
      .body.data.count as number;

  /** A dated trip and a place visit inside it that no trip holds: an `assign`. */
  const tripWithLooseVisit = async (name: string, startDay: string) => {
    const endDay = addDays(startDay, 3);
    const trip = await prisma.trip.create({
      data: {
        userId,
        name,
        startDate: new Date(`${startDay}T00:00:00Z`),
        endDate: new Date(`${endDay}T00:00:00Z`),
      },
    });
    const place = await prisma.place.create({ data: { userId, name: `${name} Dom`, ...FLORENCE } });
    await prisma.placeVisit.create({
      data: { userId, placeId: place.id, visitedAt: new Date(`${addDays(startDay, 1)}T12:00:00Z`) },
    });
    return trip;
  };

  beforeAll(async () => {
    const passwordHash = await hashPassword("test-password");
    const user = await prisma.user.create({
      data: { username: `ts-all-${stamp}`, passwordHash },
    });
    userId = user.id;
    await prisma.userSettings.create({
      data: {
        userId,
        enabledDomains: ["flight", "lodging", "poi"],
        tripSuggestionPurposes: {
          business: { enabled: true, requireEvidence: false },
          private: { enabled: true },
        },
        data: { homeAirportHistory: [{ iata: "MUC", fromDate: "2000-01-01", toDate: null }] },
      },
    });
    cookie = `auth_token=${generateToken(userId)}`;
  });

  beforeEach(async () => {
    await prisma.tripSuggestionDecision.deleteMany({ where: { userId } });
    await prisma.placeVisit.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
    await prisma.trip.deleteMany({ where: { userId } });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("keeps an old place-only link out of the open cards and the badge, but lists it with all=1", async () => {
    const today = todayIn("UTC");
    const recent = await tripWithLooseVisit("Recent", addDays(today, -40));
    const old = await tripWithLooseVisit("Old", "2019-05-02");

    const open = await list();
    expect(open.suggestions.map((s) => s.trip?.id)).toEqual([recent.id]);
    expect(open.total).toBe(1);
    expect(open.older).toBe(1);
    expect(await count()).toBe(1);

    const all = await list(true);
    expect(all.suggestions.map((s) => [s.trip?.id, s.older ?? false])).toEqual([
      [recent.id, false],
      [old.id, true],
    ]);
  });

  it("lists every candidate beyond the three open cards, and a bulk rejection of all of them is undone by id", async () => {
    for (const year of [2021, 2022, 2023, 2024])
      await tripWithLooseVisit(`T${year}`, `${year}-03-02`);
    const all = await list(true);
    expect(all.suggestions).toHaveLength(4);

    const bulk = await request(app)
      .post("/api/v1/inbox/bulk")
      .set("Cookie", cookie)
      .send({ action: "reject", items: all.suggestions.map((s) => ({ kind: "trips", id: s.id })) })
      .expect(200);
    const results = bulk.body.data.results as { outcome: string; undoable?: boolean }[];
    expect(results).toHaveLength(4);
    expect(results.every((r) => r.outcome === "done" && r.undoable)).toBe(true);
    expect((await list(true)).suggestions).toHaveLength(0);

    const undo = await request(app)
      .post("/api/v1/trip-suggestions/dismissals/undo")
      .set("Cookie", cookie)
      .send({ ids: all.suggestions.map((s) => s.id) })
      .expect(200);
    expect(undo.body.data.undone).toBe(4);
    expect((await list(true)).suggestions).toHaveLength(4);
  });

  it("refuses an undo without ids", async () => {
    await request(app)
      .post("/api/v1/trip-suggestions/dismissals/undo")
      .set("Cookie", cookie)
      .send({ ids: [] })
      .expect(400);
  });
});
