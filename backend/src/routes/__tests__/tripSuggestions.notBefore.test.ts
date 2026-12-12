import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";
import type { TripSuggestion } from "../../services/tripSuggestions/types";
import { cutBefore, notBeforeDay } from "../../services/tripSuggestions/stream";

/**
 * "Keine Reisevorschläge vor <Datum>" (owner, 2026-12-11) against a real database: the cut-off
 * removes the card from the list, the badge and the answers alike, and is not counted as hidden
 * by purpose.
 */

const SONTHOFEN = { lat: 47.5146, lon: 10.2817 };
const ON = { business: { enabled: true, requireEvidence: false }, private: { enabled: true } };

describe("trip suggestions: not before", () => {
  const stamp = Date.now();
  let userId: string;
  let cookie: string;

  const setNotBefore = (day: string | null) =>
    prisma.userSettings.update({
      where: { userId },
      data: { tripSuggestionNotBefore: day ? new Date(`${day}T00:00:00Z`) : null },
    });
  const list = async (all = false) => {
    const res = await request(app)
      .get(`/api/v1/trip-suggestions${all ? "?all=1" : ""}`)
      .set("Cookie", cookie)
      .expect(200);
    return res.body.data as {
      suggestions: TripSuggestion[];
      hidden?: Record<string, number>;
    };
  };
  const count = async () =>
    (await request(app).get("/api/v1/trip-suggestions/count").set("Cookie", cookie)).body.data
      .count as number;
  const newTrips = (s: TripSuggestion[]) => s.filter((p) => p.kind === "new_trip");

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { username: `ts-notbefore-${stamp}`, passwordHash: "x" },
    });
    userId = user.id;
    cookie = `auth_token=${generateToken(userId)}`;
    await prisma.userSettings.create({
      data: {
        userId,
        enabledDomains: ["flight", "lodging", "poi"],
        tripSuggestionPurposes: ON,
        data: { homeAirportHistory: [{ iata: "MUC", fromDate: "2000-01-01", toDate: null }] },
      },
    });
  });

  beforeEach(async () => {
    await prisma.tripSuggestionDecision.deleteMany({ where: { userId } });
    await prisma.placeVisit.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
    await prisma.lodgingStay.deleteMany({ where: { userId } });
    await prisma.lodging.deleteMany({ where: { userId } });
    await setNotBefore(null);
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
    const place = await prisma.place.create({
      data: { userId, name: "Bergbahn", city: "Sonthofen", ...SONTHOFEN, visited: true },
    });
    await prisma.placeVisit.create({
      data: { userId, placeId: place.id, visitedAt: new Date("2025-05-04T00:00:00Z") },
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("a cut-off after a candidate removes it from the list, the badge, 'Alle anzeigen' and the answers", async () => {
    const [card] = newTrips((await list()).suggestions);
    expect(card).toBeDefined();
    expect(await count()).toBeGreaterThan(0);

    await setNotBefore(addOne(card.endDay));
    const shown = await list();
    expect(newTrips(shown.suggestions)).toEqual([]);
    expect(newTrips((await list(true)).suggestions)).toEqual([]);
    expect(await count()).toBe(0);
    // A cut candidate is no "hidden by purpose" candidate.
    expect(Object.values(shown.hidden ?? {}).reduce((a, b) => a + b, 0)).toBe(0);
    for (const verb of ["dismiss", "accept"]) {
      await request(app)
        .post(`/api/v1/trip-suggestions/${encodeURIComponent(card.id)}/${verb}`)
        .set("Cookie", cookie)
        .send({})
        .expect(409);
    }
  });

  it("a candidate reaching the cut-off day stays whole, and lifting the cut-off brings it back", async () => {
    const [card] = newTrips((await list()).suggestions);
    await setNotBefore(card.endDay);
    expect(newTrips((await list()).suggestions)).toHaveLength(1);
    await setNotBefore(addOne(card.endDay));
    expect(newTrips((await list()).suggestions)).toHaveLength(0);
    await setNotBefore(null);
    expect(newTrips((await list()).suggestions)).toHaveLength(1);
  });
});

function addOne(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

describe("cutBefore", () => {
  const rows = [{ to: "2026-08-31" }, { to: "2026-09-01" }, { to: "2026-10-02" }];
  it("drops what ends before the day, keeps the day itself, and is a no-op without a cut-off", () => {
    expect(cutBefore(rows, (r) => r.to, "2026-09-01").map((r) => r.to)).toEqual([
      "2026-09-01",
      "2026-10-02",
    ]);
    expect(cutBefore(rows, (r) => r.to, null)).toHaveLength(3);
  });
  it("reads the stored date column as a plain day", () => {
    expect(notBeforeDay(new Date("2026-09-01T00:00:00Z"))).toBe("2026-09-01");
    expect(notBeforeDay(null)).toBeNull();
  });
});
