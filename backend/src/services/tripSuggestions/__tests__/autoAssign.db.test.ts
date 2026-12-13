import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { prisma } from "../../../db";
import { applyAutoAssignStock, dryRunAutoAssign, undoAutoAssign } from "../autoAssign";

/**
 * Auto-assign against a real database (owner, 2026-12-11): the Texas case. A day trip without a
 * trip lies inside the one trip that covers it; the dry run writes nothing, the stock needs the
 * confirmation, a second run is a no-op and the undo log takes the link back.
 */
describe("auto-assign: stock job", () => {
  const stamp = Date.now();
  let userId: string;
  let tripId: string;
  let looseVisitId: string;
  let farVisitId: string;

  async function visit(name: string, day: string, over: Record<string, unknown>, trip?: string) {
    const place = await prisma.place.create({
      data: { userId, name, visited: true, country: "United States", ...over } as never,
    });
    return prisma.placeVisit.create({
      data: {
        userId,
        placeId: place.id,
        tripId: trip ?? null,
        visitedAt: new Date(`${day}T12:00:00Z`),
      },
    });
  }

  beforeAll(async () => {
    userId = (
      await prisma.user.create({ data: { username: `auto-assign-${stamp}`, passwordHash: "x" } })
    ).id;
    await prisma.userSettings.create({
      data: {
        userId,
        enabledDomains: ["flight", "lodging", "poi"],
        data: { homeAirportHistory: [{ iata: "MUC", fromDate: "2000-01-01", toDate: null }] },
      },
    });
    tripId = (
      await prisma.trip.create({
        data: {
          userId,
          name: "Texas mit Wohnmobil 2022",
          startDate: new Date("2022-11-18T00:00:00Z"),
          endDate: new Date("2022-11-28T00:00:00Z"),
          startDay: new Date("2022-11-18T00:00:00Z"),
          endDay: new Date("2022-11-28T00:00:00Z"),
          status: "completed",
        },
      })
    ).id;
    await visit("Alamo", "2022-11-19", { city: "San Antonio", lat: 29.42, lon: -98.49 }, tripId);
    looseVisitId = (
      await visit("Galveston Strand", "2022-11-24", { city: "Galveston", lat: 29.3, lon: -94.8 })
    ).id;
    farVisitId = (
      await visit("Niagara", "2022-11-25", {
        city: "Niagara",
        lat: 43.08,
        lon: -79.07,
        country: "Canada",
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.placeVisit.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
    await prisma.trip.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  const tripOf = async (id: string) =>
    (await prisma.placeVisit.findUniqueOrThrow({ where: { id } })).tripId;

  it("dry run reports the Texas visit and writes nothing", async () => {
    const report = await dryRunAutoAssign(userId);
    expect(report.byDomain.place).toBe(1);
    expect(report.sample[0]).toMatchObject({ label: expect.stringContaining("Galveston") });
    expect(await tripOf(looseVisitId)).toBeNull();
  });

  it("the stock is never written without the confirmation", async () => {
    await expect(applyAutoAssignStock(userId, { confirmed: false })).rejects.toThrow(
      /confirmation/
    );
    expect(await tripOf(looseVisitId)).toBeNull();
  });

  it("links on confirmation, leaves the far visit alone, is idempotent and undoable", async () => {
    const first = await applyAutoAssignStock(userId, { confirmed: true });
    expect(first.linked).toBe(1);
    expect(await tripOf(looseVisitId)).toBe(tripId);
    expect(await tripOf(farVisitId)).toBeNull();

    const second = await applyAutoAssignStock(userId, { confirmed: true });
    expect(second.linked).toBe(0);

    const undone = await undoAutoAssign(userId, first.runId as string);
    expect(undone.restored).toBe(1);
    expect(await tripOf(looseVisitId)).toBeNull();
    // A taken-back link is never made again by a later run.
    expect((await applyAutoAssignStock(userId, { confirmed: true })).linked).toBe(0);
    expect(await tripOf(looseVisitId)).toBeNull();
  });
});

/**
 * A proposal the account dismissed ("this place does not belong to that trip") is an answer: the
 * stock job must not link the entry to that trip anyway.
 */
describe("auto-assign: respects a dismissed assignment", () => {
  const stamp = Date.now();
  let userId: string;
  let tripId: string;
  let visitId: string;

  beforeAll(async () => {
    userId = (
      await prisma.user.create({
        data: { username: `auto-assign-dismissed-${stamp}`, passwordHash: "x" },
      })
    ).id;
    await prisma.userSettings.create({
      data: {
        userId,
        enabledDomains: ["flight", "lodging", "poi"],
        data: { homeAirportHistory: [{ iata: "MUC", fromDate: "2000-01-01", toDate: null }] },
      },
    });
    tripId = (
      await prisma.trip.create({
        data: {
          userId,
          name: "Texas 2022",
          startDate: new Date("2022-11-18T00:00:00Z"),
          endDate: new Date("2022-11-28T00:00:00Z"),
          startDay: new Date("2022-11-18T00:00:00Z"),
          endDay: new Date("2022-11-28T00:00:00Z"),
          status: "completed",
        },
      })
    ).id;
    const anchor = await prisma.place.create({
      data: {
        userId,
        name: "Alamo",
        visited: true,
        country: "United States",
        city: "San Antonio",
        lat: 29.42,
        lon: -98.49,
      } as never,
    });
    await prisma.placeVisit.create({
      data: { userId, placeId: anchor.id, tripId, visitedAt: new Date("2022-11-19T12:00:00Z") },
    });
    const place = await prisma.place.create({
      data: {
        userId,
        name: "Galveston",
        visited: true,
        country: "United States",
        city: "Galveston",
        lat: 29.3,
        lon: -94.8,
      } as never,
    });
    visitId = (
      await prisma.placeVisit.create({
        data: {
          userId,
          placeId: place.id,
          tripId: null,
          visitedAt: new Date("2022-11-24T12:00:00Z"),
        },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.tripSuggestionDecision.deleteMany({ where: { userId } });
    await prisma.placeVisit.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
    await prisma.trip.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("does not link an entry whose assignment to that trip was dismissed", async () => {
    expect((await dryRunAutoAssign(userId)).total).toBe(1);
    await prisma.tripSuggestionDecision.create({
      data: {
        userId,
        kind: "assign",
        fingerprint: `assign:${tripId}:test`,
        status: "dismissed",
        targetId: tripId,
        memberKeys: [`place:${visitId}`],
      },
    });
    expect((await dryRunAutoAssign(userId)).total).toBe(0);
    expect((await applyAutoAssignStock(userId, { confirmed: true })).linked).toBe(0);
    const row = await prisma.placeVisit.findUniqueOrThrow({ where: { id: visitId } });
    expect(row.tripId).toBeNull();
  });
});
