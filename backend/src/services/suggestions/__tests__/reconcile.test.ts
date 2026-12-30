import request from "supertest";
import app from "../../../index";
import { prisma } from "../../../db";
import { generateToken } from "../../../utils/jwt";
import logger from "../../../utils/logger";
import { queueSuggestionReconcile, reconcileAllAccounts, reconcileSuggestions } from "../reconcile";

jest.mock("../../../utils/achievements", () => ({ recheckAchievements: jest.fn(async () => {}) }));

/**
 * forgejo#439 acceptance: a pending photo suggestion closes as `covered` once
 * the visit that holds it is logged — without a scan, without an accept — and
 * opens again on undo (and when the covering visit is deleted).
 */
const RATHAUS = { lat: 47.9961, lon: 7.8494 };
const PHOTOS = { lat: RATHAUS.lat + 331 / 111_195, lon: RATHAUS.lon };

let userId: string;
let cookie: string;
let tripId: string;
let placeId: string;

async function finding(over: Record<string, unknown> = {}) {
  return prisma.photoJourney.create({
    data: {
      userId,
      fingerprint: `fp-${Math.random()}`,
      kind: "visit",
      tripId,
      suggestedName: "Stadtverwaltung Freiburg",
      startDate: new Date("2026-11-11T12:10:00Z"),
      endDate: new Date("2026-11-11T12:55:00Z"),
      photoCount: 18,
      locatedCount: 18,
      ...PHOTOS,
      ...over,
    },
  });
}

async function logVisit(): Promise<string> {
  const res = await request(app)
    .post(`/api/v1/places/${placeId}/visits`)
    .set("Cookie", cookie)
    .send({ tripId, visitedAt: { local: "2026-11-11T09:30" } });
  expect(res.status).toBe(201);
  await queueSuggestionReconcile(userId);
  return res.body.data.id;
}

beforeAll(async () => {
  userId = (
    await prisma.user.create({
      data: { username: `sugg-cover-${Date.now()}`, passwordHash: "synthetic-test-hash" },
    })
  ).id;
  cookie = `auth_token=${generateToken(userId)}`;
});
afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});
beforeEach(async () => {
  await prisma.photoJourney.deleteMany({ where: { userId } });
  await prisma.lodgingStay.deleteMany({ where: { userId } });
  await prisma.lodging.deleteMany({ where: { userId } });
  await prisma.placeVisit.deleteMany({ where: { userId } });
  await prisma.place.deleteMany({ where: { userId } });
  await prisma.trip.deleteMany({ where: { userId } });
  tripId = (
    await prisma.trip.create({
      data: {
        userId,
        name: "Dienstreise Freiburg",
        startDate: new Date("2026-11-10T00:00:00Z"),
        endDate: new Date("2026-11-12T00:00:00Z"),
      },
    })
  ).id;
  placeId = (
    await prisma.place.create({
      data: { userId, name: "Rathaus Verw.geb., Freiburg", category: "landmark", ...RATHAUS },
    })
  ).id;
});

/** The row's status once the detached run has moved it off `from` (or after 2.5 s). */
async function statusAfterWrite(id: string, from: string): Promise<string> {
  let status = from;
  for (let i = 0; i < 50 && status === from; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    status = (await prisma.photoJourney.findUniqueOrThrow({ where: { id } })).status;
  }
  return status;
}

/** A visit logged over the API, then only the listener's own run. */
async function logVisitAndWait(rowId: string): Promise<string> {
  const res = await request(app)
    .post(`/api/v1/places/${placeId}/visits`)
    .set("Cookie", cookie)
    .send({ tripId, visitedAt: { local: "2026-11-11T09:30" } });
  expect(res.status).toBe(201);
  expect(await statusAfterWrite(rowId, "pending")).toBe("covered");
  return res.body.data.id;
}

describe("suggestions reconcile — forgejo#439", () => {
  it("closes a pending photo suggestion as covered once the covering visit is logged, and re-opens it on undo", async () => {
    const row = await finding();
    const visitId = await logVisit();

    const closed = await prisma.photoJourney.findUniqueOrThrow({ where: { id: row.id } });
    expect(closed.status).toBe("covered");
    expect(closed.resolvedAt).not.toBeNull();
    expect(closed.resolution).toMatchObject({
      resolution: "covered",
      coveredBy: { kind: "visit", id: visitId, name: "Rathaus Verw.geb., Freiburg" },
    });
    const pending = await request(app).get("/api/v1/photo-journeys").set("Cookie", cookie);
    expect(pending.body.data).toEqual([]);
    const covered = await request(app)
      .get("/api/v1/photo-journeys?status=covered")
      .set("Cookie", cookie);
    expect(covered.body.data.map((r: { id: string }) => r.id)).toEqual([row.id]);

    const undo = await request(app)
      .post(`/api/v1/photo-journeys/${row.id}/reopen`)
      .set("Cookie", cookie)
      .send({});
    expect(undo.status).toBe(200);
    // The user said "not covered": the next reconcile believes it.
    await reconcileSuggestions(userId);
    const reopened = await prisma.photoJourney.findUniqueOrThrow({ where: { id: row.id } });
    expect(reopened.status).toBe("pending");
    expect(reopened.resolvedAt).toBeNull();
    const again = await request(app)
      .post(`/api/v1/photo-journeys/${row.id}/reopen`)
      .set("Cookie", cookie)
      .send({});
    expect(again.status).toBe(404);
  });

  it("closes it from the write alone: the listener sees the authenticated user", async () => {
    const row = await finding();
    const res = await request(app)
      .post(`/api/v1/places/${placeId}/visits`)
      .set("Cookie", cookie)
      .send({ tripId, visitedAt: { local: "2026-11-11T09:30" } });
    expect(res.status).toBe(201);
    let status = "pending";
    for (let i = 0; i < 50 && status === "pending"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      status = (await prisma.photoJourney.findUniqueOrThrow({ where: { id: row.id } })).status;
    }
    expect(status).toBe("covered");
  });

  it("a write re-judges only the suggestions near its day, not the account's whole inbox", async () => {
    const near = await finding();
    const far = await finding({
      startDate: new Date("2025-05-01T12:10:00Z"),
      endDate: new Date("2025-05-01T12:55:00Z"),
      tripId: null,
    });
    // Would cover `far`, but was written long before the request under test.
    // So was the place.
    await prisma.place.update({
      where: { id: placeId },
      data: { updatedAt: new Date("2025-05-02T00:00:00Z") },
    });
    await prisma.placeVisit.create({
      data: {
        userId,
        placeId,
        visitedAt: new Date("2025-05-01T12:30:00Z"),
        updatedAt: new Date("2025-05-02T00:00:00Z"),
      },
    });

    await logVisitAndWait(near.id);

    const untouched = await prisma.photoJourney.findUniqueOrThrow({ where: { id: far.id } });
    expect(untouched.status).toBe("pending");
  });

  it("closes a suggestion a new trip stop holds, from the write alone", async () => {
    const row = await finding();
    const res = await request(app)
      .post(`/api/v1/trips/${tripId}/stops`)
      .set("Cookie", cookie)
      .send({ title: "Rathaus", startDate: "2026-11-11", ...PHOTOS });
    expect(res.status).toBe(201);
    expect(await statusAfterWrite(row.id, "pending")).toBe("covered");
  });

  it("re-opens through the delete request alone", async () => {
    const row = await finding();
    const visitId = await logVisitAndWait(row.id);
    const res = await request(app).delete(`/api/v1/places/visits/${visitId}`).set("Cookie", cookie);
    expect(res.status).toBeLessThan(300);
    expect(await statusAfterWrite(row.id, "covered")).toBe("pending");
  });

  it("re-opens once the last of two covering visits is deleted", async () => {
    const row = await finding();
    const first = await logVisitAndWait(row.id);
    const second = await request(app)
      .post(`/api/v1/places/${placeId}/visits`)
      .set("Cookie", cookie)
      .send({ tripId, visitedAt: { local: "2026-11-11T14:30" } });
    expect(second.status).toBe(201);
    await queueSuggestionReconcile(userId);

    await request(app).delete(`/api/v1/places/visits/${first}`).set("Cookie", cookie);
    await queueSuggestionReconcile(userId, { since: new Date(), entryIds: [first], pins: false });
    await request(app).delete(`/api/v1/places/visits/${second.body.data.id}`).set("Cookie", cookie);

    expect(await statusAfterWrite(row.id, "covered")).toBe("pending");
  });

  it("logs a failed run and leaves the write successful", async () => {
    const row = await finding();
    const warn = jest.spyOn(logger, "warn").mockImplementation(() => {});
    const broken = jest
      .spyOn(prisma.trip, "findMany")
      .mockRejectedValueOnce(new Error("synthetic") as never);
    await expect(
      queueSuggestionReconcile(userId, { since: new Date(), entryIds: [row.id], pins: false })
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ message: "suggestion_reconcile_failed" })
    );
    broken.mockRestore();
    warn.mockRestore();
  });

  it("re-opens a covered suggestion when its covering visit is deleted", async () => {
    const row = await finding();
    const visitId = await logVisit();
    expect((await prisma.photoJourney.findUniqueOrThrow({ where: { id: row.id } })).status).toBe(
      "covered"
    );
    const del = await request(app).delete(`/api/v1/places/visits/${visitId}`).set("Cookie", cookie);
    expect(del.status).toBeLessThan(300);
    await queueSuggestionReconcile(userId);
    const back = await prisma.photoJourney.findUniqueOrThrow({ where: { id: row.id } });
    expect(back.status).toBe("pending");
    expect(back.resolution).toBeNull();
  });

  it("leaves a finding on another trip pending", async () => {
    const other = await prisma.trip.create({
      data: {
        userId,
        name: "Other",
        startDate: new Date("2026-11-11T00:00:00Z"),
        endDate: new Date("2026-11-11T00:00:00Z"),
      },
    });
    const row = await finding({ tripId: other.id });
    await logVisit();
    expect((await prisma.photoJourney.findUniqueOrThrow({ where: { id: row.id } })).status).toBe(
      "pending"
    );
  });

  it("pre-fills the existing place when only the visit is missing", async () => {
    const row = await finding();
    const summary = await reconcileSuggestions(userId);
    expect(summary.photos).toMatchObject({ covered: 0, prefilled: 1 });
    const filled = await prisma.photoJourney.findUniqueOrThrow({ where: { id: row.id } });
    expect(filled.status).toBe("pending");
    expect(filled.placeId).toBe(placeId);
  });

  it("counts without writing in a dry run", async () => {
    const row = await finding();
    await prisma.placeVisit.create({
      data: {
        userId,
        placeId,
        tripId,
        visitedAt: new Date("2026-11-11T00:00:00Z"),
        visitedAtUtc: new Date("2026-11-10T23:00:00Z"),
        visitedZone: "Europe/Berlin",
        visitedPrecision: "day",
      },
    });
    const summary = await reconcileSuggestions(userId, { dryRun: true });
    expect(summary.photos.covered).toBe(1);
    expect((await prisma.photoJourney.findUniqueOrThrow({ where: { id: row.id } })).status).toBe(
      "pending"
    );
  });
});

describe("suggestions reconcile — a stay the trip already holds", () => {
  it("the start/nightly cleanup closes a stored 'Kockelscheuer' suggestion, as covered and not deleted", async () => {
    const lodging = await prisma.lodging.create({
      data: {
        userId,
        name: "Camping Kockelscheuer",
        type: "campground",
        lat: 49.620896,
        lon: 6.141171,
      },
    });
    await prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId: lodging.id,
        tripId,
        checkInDate: new Date("2026-11-10T00:00:00Z"),
        checkOutDate: new Date("2026-11-12T00:00:00Z"),
        status: "completed",
      },
    });
    const stored = await finding({
      suggestedName: "Kockelscheuer",
      lat: 49.57215,
      lon: 6.10846,
      startDate: new Date("2026-11-11T10:02:00Z"),
      endDate: new Date("2026-11-11T10:21:00Z"),
    });
    const elsewhere = await finding({
      suggestedName: "Forum",
      lat: 49.6006,
      lon: 6.1142,
      startDate: new Date("2026-11-11T10:02:00Z"),
      endDate: new Date("2026-11-11T10:21:00Z"),
    });

    const done = await reconcileAllAccounts();

    expect(done.covered).toBeGreaterThanOrEqual(1);
    const closed = await prisma.photoJourney.findUniqueOrThrow({ where: { id: stored.id } });
    expect(closed.status).toBe("covered");
    expect(closed.resolution).toMatchObject({
      coveredBy: { kind: "lodging", name: "Camping Kockelscheuer" },
    });
    expect(
      (await prisma.photoJourney.findUniqueOrThrow({ where: { id: elsewhere.id } })).status
    ).toBe("pending");
  });
});
