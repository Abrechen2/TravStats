import { describe, it, expect, beforeEach, afterAll } from "@jest/globals";
import { prisma } from "../db";
import { SHIP_IMO_CORRECTIONS, seedShipsFromCSV } from "../seedShipsFromCSV";

describe("seedShipsFromCSV", () => {
  beforeEach(async () => {
    // Wipe ALL rows (incl. isUserAdded) so each test starts clean. The
    // isUserAdded test below relies on AIDAnova not pre-existing.
    await prisma.ship.deleteMany({});
  });

  afterAll(async () => {
    // Leave the dev DB populated with the real seed data.
    await prisma.ship.deleteMany({});
    await seedShipsFromCSV();
    await prisma.$disconnect();
  });

  it("inserts rows from CSV", async () => {
    const count = await seedShipsFromCSV();
    expect(count).toBeGreaterThanOrEqual(20);
  });

  it("is idempotent", async () => {
    await seedShipsFromCSV();
    const second = await seedShipsFromCSV();
    expect(second).toBe(0);
  });

  it("respects isUserAdded flag", async () => {
    const s = await prisma.ship.create({
      data: { name: "AIDAnova", imo: "9781865", cruiseLine: "AIDA Cruises", isUserAdded: true },
    });
    await seedShipsFromCSV();
    const reloaded = await prisma.ship.findUnique({ where: { id: s.id } });
    expect(reloaded?.isUserAdded).toBe(true);
  });

  it("corrects the seeded Mein Schiff IMOs on an existing catalogue, once (link 2026-11-28)", async () => {
    // A catalogue seeded from the old CSV: Mein Schiff 2 under a number no ship carries, and
    // Mein Schiff 6 under the real Mein Schiff 5 number.
    for (const fix of SHIP_IMO_CORRECTIONS)
      await prisma.ship.create({
        data: { name: fix.name, imo: fix.wrong, cruiseLine: "TUI Cruises", isUserAdded: false },
      });
    const own = await prisma.ship.create({
      data: { name: "Mein Schiff 2", imo: null, cruiseLine: "TUI Cruises", isUserAdded: true },
    });
    await seedShipsFromCSV();
    await seedShipsFromCSV();
    const imoOf = async (name: string) =>
      (
        await prisma.ship.findMany({ where: { name, isUserAdded: false }, select: { imo: true } })
      ).map((s) => s.imo);
    expect(await imoOf("Mein Schiff 2")).toEqual(["9783576"]);
    expect(await imoOf("Mein Schiff 5")).toEqual(["9753193"]);
    expect(await imoOf("Mein Schiff 6")).toEqual(["9753208"]);
    expect(await imoOf("Mein Schiff 7")).toEqual(["9851189"]);
    expect(await prisma.ship.count({ where: { imo: "9834624" } })).toBe(0);
    expect((await prisma.ship.findUnique({ where: { id: own.id } }))?.imo).toBeNull();
  });

  it("leaves a user-added ship under an old number alone", async () => {
    const s = await prisma.ship.create({
      data: { name: "Mein Schiff 2", imo: "9834624", cruiseLine: "TUI Cruises", isUserAdded: true },
    });
    await seedShipsFromCSV();
    expect((await prisma.ship.findUnique({ where: { id: s.id } }))?.imo).toBe("9834624");
  });
});
