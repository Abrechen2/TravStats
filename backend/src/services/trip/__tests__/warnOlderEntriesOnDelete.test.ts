import { afterAll, afterEach, describe, expect, it, jest } from "@jest/globals";

import { prisma } from "../../../db";
import logger from "../../../utils/logger";
import { warnOlderEntriesOnDelete } from "../warnOlderEntriesOnDelete";

const PREFIX = "warn-older-";

/**
 * 2026-11-28: a trip delete took entries that had been filed onto the trip after they were made
 * elsewhere. A delete that is about to take entries OLDER than the trip itself says so in the log.
 */
describe("warnOlderEntriesOnDelete", () => {
  afterEach(async () => {
    jest.restoreAllMocks();
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function tripWithJournal(entryCreatedAt: Date) {
    const user = await prisma.user.create({
      data: { username: `${PREFIX}${Date.now()}`, passwordHash: "x" },
    });
    const trip = await prisma.trip.create({ data: { userId: user.id, name: "Lissabon" } });
    await prisma.tripJournalEntry.create({
      data: { tripId: trip.id, date: new Date(), body: "x", createdAt: entryCreatedAt },
    });
    return trip;
  }

  it("logs a warning with the counts when a trip delete would take entries older than the trip", async () => {
    const warn = jest.spyOn(logger, "warn").mockImplementation(() => undefined as never);
    const trip = await tripWithJournal(new Date("2020-01-01T00:00:00Z"));

    const counts = await prisma.$transaction((tx) => warnOlderEntriesOnDelete(tx, trip));

    expect(counts).toMatchObject({ journal: 1, stops: 0, routes: 0, expenses: 0, photos: 0 });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ tripId: trip.id, olderThanTrip: counts }),
      expect.stringContaining("created before the trip")
    );
  });

  it("stays quiet when every entry is younger than the trip", async () => {
    const warn = jest.spyOn(logger, "warn").mockImplementation(() => undefined as never);
    const trip = await tripWithJournal(new Date(Date.now() + 60_000));

    await prisma.$transaction((tx) => warnOlderEntriesOnDelete(tx, trip));

    expect(warn).not.toHaveBeenCalled();
  });
});
