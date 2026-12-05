import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { prisma } from "../../../db";
import { JWT_SECRET } from "../../../utils/jwtSecret";
import travplanRouter from "../../../routes/travplan";
import { setClockForTests } from "../../../shared/time/clock";
import { errorHandler } from "../../../middleware/errorHandler";

jest.mock("../availability", () => ({
  travPlanOffered: async () => true,
  assertTravPlanOffered: async () => undefined,
  travPlanUserEnabled: async () => true,
  assertTravPlanForUser: async () => undefined,
}));

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/v1", travplanRouter);
app.use(errorHandler);
let owner: string;
const cookie = () => "auth_token=" + jwt.sign({ userId: owner, epoch: 0 }, JWT_SECRET);
const post = (url: string, body: object) =>
  request(app)
    .post("/api/v1" + url)
    .set("Cookie", cookie())
    .send(body);

beforeAll(async () => {
  owner = (
    await prisma.user.create({
      data: { username: "plan-status-" + randomUUID(), passwordHash: "x", isAdmin: false },
    })
  ).id;
  await prisma.travelPlanConfig.upsert({
    where: { id: "default" },
    create: { enabled: true },
    update: { enabled: true },
  });
});
afterAll(async () => {
  await prisma.user.deleteMany({ where: { username: { startsWith: "plan-status-" } } });
  await prisma.$disconnect();
});


/**
 * A plan's trip is born with explicit zones (`settings.timezone`). Its first status used to be the
 * literal "planned" whatever the dates said; it is now the status of its own days read in that
 * zone (ADR 0004 §6) — the answer every later recompute and the sweep give.
 */
const plan = (startDay: string, endDay: string, timezone?: string) =>
  post("/travplan/plans", {
    name: "Status trip",
    clientRef: randomUUID(),
    settings: { destination: "Honolulu", startDay, endDay, ...(timezone ? { timezone } : {}) },
  });
const statusOf = async (tripId: string) =>
  (await prisma.trip.findUniqueOrThrow({ where: { id: tripId } })).status;

describe("a new plan's first trip status", () => {
  afterEach(() => setClockForTests(null));

  it("is derived from its dates, not the literal planned", async () => {
    setClockForTests(new Date("2026-12-05T12:00:00Z"));
    const res = await plan("2026-11-01", "2026-11-05");
    expect(res.status).toBe(201);
    expect(await statusOf(res.body.tripId)).toBe("completed");
  });

  it("reads the days in the plan's own zone", async () => {
    // 05:00Z on 5 Dec: over on a UTC clock, but the day has not begun in Honolulu (10:00Z).
    setClockForTests(new Date("2026-12-05T05:00:00Z"));
    const res = await plan("2026-12-05", "2026-12-05", "Pacific/Honolulu");
    expect(res.status).toBe(201);
    expect(await statusOf(res.body.tripId)).toBe("planned");
  });
});
