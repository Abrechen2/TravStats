import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";

jest.mock("../../utils/achievements", () => ({ recheckAchievements: jest.fn(async () => {}) }));

/** A pending finding made before the charger rule gets the preselection at read time. */
let userId: string;
let cookie: string;

beforeAll(async () => {
  userId = (
    await prisma.user.create({
      data: { username: `stay-charger-${Date.now()}`, passwordHash: "synthetic-test-hash" },
    })
  ).id;
  cookie = `auth_token=${generateToken(userId)}`;
});
afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: userId } });
});

const stay = (i: number) => ({
  userId,
  fingerprint: `cap-${i}`,
  sourceStartAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
  sourceEndAt: new Date(Date.UTC(2026, 0, 1, 0, i, 30)),
  sourceLat: 37.5,
  sourceLon: 126.9,
  startAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
  endAt: new Date(Date.UTC(2026, 0, 1, 0, i, 30)),
  lat: 37.5,
  lon: 126.9,
  zone: "Asia/Seoul",
  pointCount: 4,
  evidence: {},
});

it("names the charger beside a short stop on a pending finding", async () => {
  const evidence = {
    visit: {
      durationMs: 21 * 60_000,
      distanceM: 36,
      venue: { name: "Rasthaus", type: "restaurant" },
      alternatives: [{ name: "Schnelllader", type: "charging_station", distanceM: 49 }],
    },
  };
  await prisma.dawarichStay.createMany({ data: [{ ...stay(0), evidence }] });
  const res = await request(app).get("/api/v1/dawarich-stays").set("Cookie", cookie);
  expect(res.body.data[0].evidence.chargerNearby).toEqual({ name: "Schnelllader" });
  expect(res.body.data[0].evidence.visit.venue.name).toBe("Rasthaus");
});
