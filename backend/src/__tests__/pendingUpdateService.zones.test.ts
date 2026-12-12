/**
 * rc.10 zone completeness: applying a live update never flips a row's time
 * semantics to UTC without the airport zones next to it, and a changed airport
 * moves the zone with it. The local time shown stays what the airports say.
 */
import { prisma } from "../db";
import { applyPendingUpdate } from "../services/pendingUpdateService";
import { clearAirportCache } from "../services/airportCache";

describe("applyPendingUpdate writes the airport zones (rc.10)", () => {
  let userId: string;
  const iata = `Z${String(Date.now()).slice(-2)}`;

  beforeAll(async () => {
    userId = (
      await prisma.user.create({
        data: { username: `pu-zones-${Date.now()}`, passwordHash: "x" },
      })
    ).id;
  });
  afterAll(async () => {
    await prisma.pendingFlightUpdate.deleteMany({ where: { userId } });
    await prisma.pendingUpdateStatistics.deleteMany({ where: { userId } });
    await prisma.flight.deleteMany({ where: { userId } });
    await prisma.airport.deleteMany({ where: { iata } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });

  const flight = (over: Record<string, unknown> = {}) =>
    prisma.flight.create({
      data: {
        userId,
        airline: "Ethiopian",
        flightNumber: "ET706",
        depIata: "ADD",
        arrIata: "FRA",
        depLat: 8.9779,
        depLon: 38.7993,
        arrLat: 50.0379,
        arrLon: 8.5622,
        departureTime: new Date("2026-06-02T20:55:00.000Z"),
        arrivalTime: new Date("2026-06-03T03:25:00.000Z"),
        status: "flown",
        depTimeSemantics: "LEGACY_FAKE_UTC",
        arrTimeSemantics: "LEGACY_FAKE_UTC",
        ...over,
      },
    });
  const update = (flightId: string, proposedData: Record<string, string>) =>
    prisma.pendingFlightUpdate.create({
      data: {
        flightId,
        userId,
        status: "pending",
        originalData: {},
        proposedData,
        changes: [],
        apiSource: "airlabs",
        fetchedAt: new Date(),
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });

  it("fills the missing zones when it flips the semantics to UTC", async () => {
    const f = await flight();
    const u = await update(f.id, {
      departureTime: "2026-06-02T18:05:00.000Z",
      arrivalTime: "2026-06-03T02:25:00.000Z",
    });
    await applyPendingUpdate(u.id, userId);
    const after = await prisma.flight.findUniqueOrThrow({ where: { id: f.id } });
    expect(after.depTimeSemantics).toBe("UTC");
    expect(after.depTimezone).toBe("Africa/Addis_Ababa");
    expect(after.arrTimezone).toBe("Europe/Berlin");
  });

  it("moves the zone with a changed airport", async () => {
    await prisma.airport.create({
      data: { iata, name: "Zone Test", lat: 35.55, lon: 139.78, timezone: "Asia/Tokyo" },
    });
    clearAirportCache();
    const f = await flight({
      depTimezone: "Africa/Addis_Ababa",
      arrTimezone: "Europe/Berlin",
      depTimeSemantics: "UTC",
      arrTimeSemantics: "UTC",
    });
    const u = await update(f.id, { depIata: iata });
    await applyPendingUpdate(u.id, userId);
    const after = await prisma.flight.findUniqueOrThrow({ where: { id: f.id } });
    expect(after.depIata).toBe(iata);
    expect(after.depTimezone).toBe("Asia/Tokyo");
    expect(after.arrTimezone).toBe("Europe/Berlin");
  });
});
