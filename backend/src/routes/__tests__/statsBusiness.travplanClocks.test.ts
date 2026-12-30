/**
 * forgejo#475 — early TravPlan confirmations were stored `historical` although
 * both clocks are real. Both business surfaces must select enough columns to
 * measure them, as `/stats/summary` does.
 */
import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";

const USERNAME = "statsBusinessTravplanUser";

describe("business statistics — timed TravPlan rows", () => {
  let cookie: string;

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: USERNAME } });
    const user = await prisma.user.create({
      data: { username: USERNAME, passwordHash: await hashPassword("password123") },
    });
    cookie = `auth_token=${generateToken(user.id)}`;
    await prisma.flight.create({
      data: {
        userId: user.id,
        flightNumber: "XX1",
        depLat: 0,
        depLon: 0,
        arrLat: 0,
        arrLon: 1,
        status: "historical",
        externalRef: "travplan:item-1",
        departureTime: new Date("2026-06-01T10:00:00Z"),
        arrivalTime: new Date("2026-06-01T12:00:00Z"),
      },
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: USERNAME } });
  });

  it("measures the clocks on /stats/business and on /stats/page", async () => {
    const own = await request(app).get("/api/v1/stats/business").set("Cookie", cookie);
    const page = await request(app)
      .get("/api/v1/stats/page?include=business")
      .set("Cookie", cookie);
    expect(own.body.avgFlightDuration).toBe(2);
    expect(page.body.business.avgFlightDuration).toBe(2);
  });
});
