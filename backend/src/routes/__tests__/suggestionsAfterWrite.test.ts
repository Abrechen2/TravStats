/**
 * forgejo#439: pending place suggestions are re-judged after every write that
 * can cover one — a place visit, a lodging stay, a flight, a trip's dates —
 * not only at the next scan.
 */
import { describe, it, expect, beforeEach, jest } from "@jest/globals";
import express from "express";
import request from "supertest";

const queueSuggestionReconcile = jest.fn<(userId: string, write: unknown) => Promise<void>>();
jest.mock("../../services/suggestions/reconcile", () => ({
  queueSuggestionReconcile: (userId: string, write: unknown) =>
    queueSuggestionReconcile(userId, write),
}));

import afterWriteRouter from "../suggestionsAfterWrite";

function makeApp(status: number, locals: Record<string, unknown> = {}): express.Express {
  const app = express();
  app.use("/api/v1", afterWriteRouter);
  app.use("/api/v1", (req, res) => {
    (req as express.Request & { userId?: string }).userId = "u1";
    Object.assign(res.locals, locals);
    res.status(status).json({});
  });
  return app;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  queueSuggestionReconcile.mockReset();
  queueSuggestionReconcile.mockResolvedValue(undefined);
});

describe("suggestion reconcile after a write (forgejo#439)", () => {
  it("queues nothing when a bulk edit says it wrote nothing", async () => {
    await request(makeApp(200, { wroteNothing: true }))
      .post("/api/v1/flights/bulk-edit")
      .send({});
    await settle();
    expect(queueSuggestionReconcile).not.toHaveBeenCalled();
  });

  it.each<["post" | "patch" | "delete" | "put", string]>([
    ["post", "/api/v1/places/p1/visits"],
    ["patch", "/api/v1/places/visits/v1"],
    ["delete", "/api/v1/places/visits/v1"],
    ["post", "/api/v1/lodging/l1/stays"],
    ["put", "/api/v1/flights/f1"],
    ["patch", "/api/v1/trips/t1"],
    // Writes that add or move a covering entry and queued nothing.
    ["post", "/api/v1/trips/t1/stops"],
    ["delete", "/api/v1/trips/t1/stops/s1"],
    ["post", "/api/v1/flights/bulk-edit"],
    ["post", "/api/v1/lodging/stays/bulk-edit"],
    ["post", "/api/v1/places/p1/merge"],
    ["post", "/api/v1/trips/t1/flights"],
  ])("queues a run after %s %s", async (method, path) => {
    await request(makeApp(200))[method](path).send({});
    await settle();
    expect(queueSuggestionReconcile).toHaveBeenCalledWith(
      "u1",
      expect.objectContaining({ since: expect.any(Date) })
    );
  });

  it.each<["post" | "patch", string, boolean]>([
    ["post", "/api/v1/places", true],
    ["patch", "/api/v1/places/p1", true],
    ["post", "/api/v1/places/p1/visits", false],
    ["patch", "/api/v1/places/visits/v1", false],
    ["post", "/api/v1/lodging/l1/stays", false],
  ])("asks by pin only for a written place or lodging: %s %s", async (method, path, pins) => {
    await request(makeApp(200))[method](path).send({});
    await settle();
    expect(queueSuggestionReconcile).toHaveBeenCalledWith("u1", expect.objectContaining({ pins }));
  });

  it.each<["post" | "put" | "delete", string]>([
    ["delete", "/api/v1/trips/t1"],
    ["delete", "/api/v1/lodging-import/batches/b1"],
    ["post", "/api/v1/trips/merge"],
    ["post", "/api/v1/lodging-import/commit"],
    ["post", "/api/v1/place-import/commit"],
    ["post", "/api/v1/flights/batch"],
    ["delete", "/api/v1/import-batches/b1"],
    ["put", "/api/v1/roadtrips/r1/stations"],
    ["post", "/api/v1/trips/bookings/k1/flights"],
  ])("judges every row when a write takes entries along: %s %s", async (method, path) => {
    await request(makeApp(200))[method](path).send({});
    await settle();
    expect(queueSuggestionReconcile).toHaveBeenCalledWith("u1", undefined);
  });

  it("names the written entry's ids, so a delete can re-open what it had closed", async () => {
    await request(makeApp(200)).delete("/api/v1/places/visits/v1").send({});
    await settle();
    expect(queueSuggestionReconcile).toHaveBeenCalledWith(
      "u1",
      expect.objectContaining({ entryIds: ["v1"] })
    );
  });

  it("does nothing for a refused write, a read, or another path", async () => {
    await request(makeApp(400)).post("/api/v1/places/p1/visits").send({});
    await request(makeApp(200)).get("/api/v1/places");
    await request(makeApp(200)).post("/api/v1/rail").send({});
    await settle();
    expect(queueSuggestionReconcile).not.toHaveBeenCalled();
  });
});
