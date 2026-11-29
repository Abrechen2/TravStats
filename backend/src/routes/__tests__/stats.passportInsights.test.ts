import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";

/**
 * The passport page's KPIs, milestones and track review list (passport-weltbilanz)
 * from a seeded account over a real database:
 * - PT: a completed stay 2023-08-01..04; JP: a completed stay 2024-04-01..03
 *   inside the trip "Japan".
 * - TD: TravTrack country-day plus a two-hour stop in N'Djamena → ground contact.
 * - NE: TravTrack country-day plus an overflight at 11 km → stays "Prüfen".
 */
describe("GET /api/v1/stats/passport — insights (passport-weltbilanz)", () => {
  let user: { id: string };
  let authCookie: string;
  let tripId: string;

  const stay = async (iso: string, name: string, checkIn: string, checkOut: string) => {
    const lodging = await prisma.lodging.create({
      data: { userId: user.id, name, isoCountryCode: iso, visited: true },
    });
    await prisma.lodgingStay.create({
      data: {
        userId: user.id,
        lodgingId: lodging.id,
        checkIn: new Date(`${checkIn}T00:00:00Z`),
        checkOut: new Date(`${checkOut}T00:00:00Z`),
        status: "completed",
      },
    });
  };
  const fixes = (
    start: string,
    n: number,
    stepMin: number,
    at: (i: number) => { lat: number; lon: number; speedMps: number; altitudeM: number }
  ) =>
    Array.from({ length: n }, (_, i) => {
      const t = new Date(Date.parse(start) + i * stepMin * 60_000);
      const p = at(i);
      return {
        userId: user.id,
        t,
        tS: Math.floor(t.getTime() / 1000),
        ...p,
        accuracyM: 10,
        origin: "companion:test",
        originRef: `${t.getTime()}:${p.lat}:${p.lon}`,
      };
    });

  beforeAll(async () => {
    user = await prisma.user.create({
      data: {
        username: `passport-insights-${Date.now()}`,
        passwordHash: await hashPassword("test-password"),
        isActive: true,
      },
    });
    authCookie = `auth_token=${generateToken(user.id)}`;
    await stay("PT", "Casa Lisboa", "2023-08-01", "2023-08-04");
    await stay("JP", "Ryokan", "2024-04-01", "2024-04-03");
    const trip = await prisma.trip.create({
      data: {
        userId: user.id,
        name: "Japan",
        startDate: new Date("2024-04-01T00:00:00Z"),
        endDate: new Date("2024-04-05T00:00:00Z"),
        status: "completed",
      },
    });
    tripId = trip.id;
    await prisma.countryDay.createMany({
      data: [
        { userId: user.id, date: new Date("2025-02-10T00:00:00Z"), countryCode: "TD", source: "travtrack", pointCount: 25, spanKm: 0.1 }, // prettier-ignore
        { userId: user.id, date: new Date("2025-02-12T00:00:00Z"), countryCode: "NE", source: "travtrack", pointCount: 12, spanKm: 300 }, // prettier-ignore
      ],
    });
    await prisma.travTrackPoint.createMany({
      data: [
        // Two hours in N'Djamena, a few metres of wobble.
        ...fixes("2025-02-10T09:00:00Z", 25, 5, (i) => ({ lat: 12.11 + (i % 2) * 0.0001, lon: 15.05, speedMps: 0, altitudeM: 300 })), // prettier-ignore
        // Over Niger at cruise: 60 km between fixes.
        ...fixes("2025-02-12T10:00:00Z", 12, 4, (i) => ({ lat: 16 + i * 0.5, lon: 9 + i * 0.2, speedMps: 240, altitudeM: 11000 })), // prettier-ignore
      ],
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: user.id } }).catch(() => {});
  });

  it("answers the KPIs, the days abroad and the per-country trip counts", async () => {
    const res = await request(app).get("/api/v1/stats/passport").set("Cookie", authCookie);
    expect(res.status).toBe(200);
    const { summary, insights, countries } = res.body;
    expect(summary.visitedCountries).toBe(2);
    expect(summary.continentsVisited).toBe(2);
    // No home country: every attested day is abroad, and no two countries share a day here.
    const sum = countries.reduce((n: number, c: { daysPresent: number }) => n + c.daysPresent, 0);
    expect(insights.daysAbroad).toBe(sum);
    expect(insights.daysAbroad).toBeGreaterThan(0);
    expect(countries.find((c: { code: string }) => c.code === "JP")).toMatchObject({
      firstDate: "2024-04-01",
      trips: 1,
    });
    expect(insights.countriesByYear).toEqual([
      { year: 2023, count: 1 },
      { year: 2024, count: 1 },
    ]);
  });

  it("dates each new continent from its evidence and links the trip", async () => {
    const res = await request(app).get("/api/v1/stats/passport").set("Cookie", authCookie);
    const continents = res.body.insights.milestones.filter((m: { kind: string }) => m.kind === "continent"); // prettier-ignore
    expect(continents.map((m: { countryCode: string }) => m.countryCode)).toEqual(["PT", "JP"]);
    expect(continents[1]).toMatchObject({ date: "2024-04-01", evidence: "lodging", tripId, tripName: "Japan" }); // prettier-ignore
    expect(res.body.insights.milestones.find((m: { kind: string }) => m.kind === "firstOutsideEurope")).toMatchObject({ countryCode: "JP" }); // prettier-ignore
  });

  it("confirms the two-hour stop and keeps the overflight to review", async () => {
    const res = await request(app).get("/api/v1/stats/passport").set("Cookie", authCookie);
    expect(res.body.countries.find((c: { code: string }) => c.code === "TD")).toMatchObject({
      kinds: ["track"],
      tier: "transited",
      visited: false,
    });
    expect(res.body.unconfirmedCountries.map((c: { code: string }) => c.code)).toEqual(["NE"]);
  });

  it("filters the year view to that year's milestones", async () => {
    const res = await request(app)
      .get("/api/v1/stats/passport?year=2024")
      .set("Cookie", authCookie);
    expect(res.status).toBe(200);
    const dates = res.body.insights.milestones.map((m: { date: string }) => m.date.slice(0, 4));
    expect(new Set(dates)).toEqual(new Set(["2024"]));
    expect(res.body.insights.countriesByYear).toHaveLength(2);
    // Japan was the account's first Asian country, and that happened in 2024.
    expect(res.body.insights.newContinentsThisYear).toBe(1);
  });
});
