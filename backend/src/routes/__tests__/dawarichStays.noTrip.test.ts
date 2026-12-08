import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";

/**
 * The Companion's everyday visits (a customer visit, no trip): a pending TravTrack finding that
 * names no trip is listed like any other, inside and outside the from/to window.
 */
const USER = `staysnotrip-${Date.now()}`;

describe("GET /dawarich-stays without a trip", () => {
  let userId: string;
  let cookie: string;
  const at = (day: string) => new Date(`${day}T10:00:00Z`);
  const stay = (fingerprint: string, day: string, over: Record<string, unknown> = {}) =>
    prisma.dawarichStay.create({
      data: {
        userId,
        fingerprint,
        sourceStartAt: at(day),
        sourceEndAt: new Date(at(day).getTime() + 3_600_000),
        sourceLat: 48.1,
        sourceLon: 11.5,
        startAt: at(day),
        endAt: new Date(at(day).getTime() + 3_600_000),
        lat: 48.1,
        lon: 11.5,
        zone: "Europe/Berlin",
        pointCount: 0,
        evidence: { source: "travtrack", zone: "Europe/Berlin" },
        name: "Kunde Müller GmbH",
        provider: "travtrack",
        ...over,
      },
    });

  beforeAll(async () => {
    const u = await prisma.user.create({
      data: { username: USER, passwordHash: await hashPassword("password123") },
    });
    userId = u.id;
    cookie = `auth_token=${generateToken(u.id)}`;
    await prisma.userSettings.create({ data: { userId, data: {}, locationProvider: "travtrack" } });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: USER } });
    await prisma.$disconnect();
  });

  it("lists a pending finding with no trip, and the window still narrows it", async () => {
    const trip = await prisma.trip.create({ data: { userId, name: "Messe" } });
    const everyday = await stay("nt-1", "2026-03-02");
    const onTrip = await stay("nt-2", "2026-03-03", { tripId: trip.id });
    const all = await request(app).get("/api/v1/dawarich-stays").set("Cookie", cookie);
    expect(all.status).toBe(200);
    expect(all.body.data.map((s: { id: string }) => s.id).sort()).toEqual(
      [everyday.id, onTrip.id].sort()
    );
    const item = all.body.data.find((s: { id: string }) => s.id === everyday.id);
    expect(item).toMatchObject({ tripId: null, name: "Kunde Müller GmbH", status: "pending" });
    const window = await request(app)
      .get("/api/v1/dawarich-stays?from=2026-03-02T00:00:00Z&to=2026-03-02T23:59:59Z")
      .set("Cookie", cookie);
    expect(window.body.data.map((s: { id: string }) => s.id)).toEqual([everyday.id]);
  });
});
