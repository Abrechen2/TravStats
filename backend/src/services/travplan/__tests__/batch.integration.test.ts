import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { prisma } from "../../../db";
import { JWT_SECRET } from "../../../utils/jwtSecret";
import travplanRouter from "../../../routes/travplan";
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
      data: { username: "plan-batch-" + randomUUID(), passwordHash: "x", isAdmin: false },
    })
  ).id;
  await prisma.travelPlanConfig.upsert({
    where: { id: "default" },
    create: { enabled: true },
    update: { enabled: true },
  });
});
afterAll(async () => {
  await prisma.user.deleteMany({ where: { username: { startsWith: "plan-batch-" } } });
  await prisma.$disconnect();
});

async function create() {
  const r = await post("/travplan/plans", {
    name: "Batch trip",
    clientRef: randomUUID(),
    settings: { destination: "Madeira", startDay: "2026-11-12", endDay: "2026-11-19" },
  });
  expect(r.status).toBe(201);
  return r.body;
}
const write = (plan: { tripId: string; revision: number }, operation: unknown) =>
  post("/trips/" + plan.tripId + "/plan/mutations", {
    operation,
    clientRef: randomUUID(),
    baseRevision: plan.revision,
  });
const task = (title: string) => ({ type: "upsert", collection: "tasks", value: taskValue(title) });
const taskValue = (title: string) => ({ id: randomUUID(), title, due: null, done: false });

describe("TravPlan batch operation", () => {
  it("applies every operation of a batch as one revision and one mutation", async () => {
    const p = await create();
    const r = await write(p, {
      type: "batch",
      operations: [{ type: "settings", values: { budget: 500 } }, task("a"), task("b")],
    });
    expect(r.status).toBe(200);
    expect(r.body.revision).toBe(p.revision + 1);
    expect(r.body.state.budget).toBe(500);
    expect(r.body.state.tasks.map((t: { title: string }) => t.title)).toEqual(["a", "b"]);
    expect(await prisma.travelPlanMutation.count({ where: { id: r.body.lastMutationId } })).toBe(1);
  });

  it("rolls the whole batch back when one operation fails", async () => {
    const p = await create();
    const r = await write(p, {
      type: "batch",
      operations: [
        task("kept?"),
        { type: "assign_idea", ideaId: randomUUID(), day: null, time: null, duration: null },
      ],
    });
    expect(r.status).toBe(404);
    const after = await request(app)
      .get("/api/v1/trips/" + p.tripId + "/plan")
      .set("Cookie", cookie());
    expect(after.body.revision).toBe(p.revision);
    expect(after.body.state.tasks).toEqual([]);
  });

  it("restores the state from before the whole batch on undo", async () => {
    const p = await create();
    const a = await write(p, { type: "batch", operations: [task("x"), task("y")] });
    expect(a.status).toBe(200);
    const b = await write(a.body, { type: "undo", mutationId: a.body.lastMutationId });
    expect(b.status).toBe(200);
    expect(b.body.state.tasks).toEqual([]);
  });

  it.each([
    ["batch", { type: "batch", operations: [task("n")] }],
    ["undo", { type: "undo", mutationId: randomUUID() }],
    ["execution", { type: "execution", id: randomUUID(), execution: "skipped" }],
    ["handover", { type: "handover" }],
  ])("refuses a nested %s with its own code", async (_n, inner) => {
    const p = await create();
    const r = await write(p, { type: "batch", operations: [task("t"), inner] });
    expect(r.status).toBe(400);
    expect(r.body.code ?? r.body.error?.code).toBe("PLAN_BATCH_OPERATION_NOT_ALLOWED");
  });

  it("refuses more than 10 operations and an empty batch", async () => {
    const p = await create();
    const many = Array.from({ length: 11 }, (_, i) => task("t" + i));
    expect((await write(p, { type: "batch", operations: many })).status).toBe(400);
    expect((await write(p, { type: "batch", operations: [] })).status).toBe(400);
    expect((await write(p, { type: "batch", operations: many.slice(0, 10) })).status).toBe(200);
  });
});
