import { prisma } from "../../db";
import { setClockForTests } from "../../shared/time/clock";
import { sweepStatuses } from "../statusSweep";
import { recomputeTripStatus } from "../tripStatusService";
import { statusFromOwnDates } from "../trips/ownDatesStatus";

/**
 * ADR 0004 §6, rule 5. A day begins in the zone of the entry that names it, else in the home
 * zone IN FORCE THEN (`home_zone_spans`) — not the zone the profile names today.
 */
const USER = "status-homezone-ports";

describe("rule 5 — dated home zone and port zones in every status writer", () => {
  let userId: string;

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: USER } });
    userId = (await prisma.user.create({ data: { username: USER, passwordHash: "x" } })).id;
  });
  afterAll(async () => {
    setClockForTests(null);
    await prisma.user.deleteMany({ where: { username: USER } });
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    setClockForTests(null);
    await prisma.cruise.deleteMany({ where: { userId } });
    await prisma.lodgingStay.deleteMany({ where: { userId } });
    await prisma.lodging.deleteMany({ where: { userId } });
    await prisma.trip.deleteMany({ where: { userId } });
    await prisma.homeZoneSpan.deleteMany({ where: { userId } });
    await prisma.userSettings.deleteMany({ where: { userId } });
  });

  /** Berlin until 1 Dec 2026, New York since; the profile names New York today. */
  const movedToNewYork = async () => {
    await prisma.userSettings.create({
      data: { userId, data: { display: { timezone: "America/New_York" } } },
    });
    await prisma.homeZoneSpan.createMany({
      data: [
        { userId, fromAt: new Date(0), zone: "Europe/Berlin" },
        { userId, fromAt: new Date("2026-12-01T00:00:00Z"), zone: "America/New_York" },
      ],
    });
  };

  // Entry day 25 Nov begins 24 Nov 23:00Z in Berlin (the zone then) but 25 Nov 05:00Z in New York.
  const OWN = {
    startDate: new Date("2026-11-25T00:00:00Z"),
    endDate: new Date("2026-11-25T00:00:00Z"),
  };
  const NOW_BETWEEN = new Date("2026-11-25T02:00:00Z");

  it("a profile zone change after the fact does not move an old trip's recomputed status", async () => {
    await movedToNewYork();
    setClockForTests(NOW_BETWEEN);
    const trip = await prisma.trip.create({
      data: { userId, name: "Old", ...OWN, status: "planned" },
    });
    await recomputeTripStatus(trip.id);
    expect((await prisma.trip.findUniqueOrThrow({ where: { id: trip.id } })).status).toBe(
      "completed"
    );
  });

  it("the hourly sweep reads the same dated home zone", async () => {
    await movedToNewYork();
    setClockForTests(NOW_BETWEEN);
    const trip = await prisma.trip.create({
      data: { userId, name: "Old", ...OWN, status: "planned" },
    });
    await sweepStatuses(NOW_BETWEEN);
    expect((await prisma.trip.findUniqueOrThrow({ where: { id: trip.id } })).status).toBe(
      "completed"
    );
  });

  it("a new trip's own-dates status reads the dated home zone", async () => {
    await movedToNewYork();
    setClockForTests(NOW_BETWEEN);
    expect(await statusFromOwnDates(userId, OWN.startDate, OWN.endDate)).toBe("completed");
  });

  it("the hourly sweep of a stay without its own zone reads the dated home zone, not the profile's", async () => {
    await movedToNewYork();
    setClockForTests(NOW_BETWEEN);
    const lodging = await prisma.lodging.create({ data: { userId, name: "Hotel" } });
    const stay = await prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId: lodging.id,
        checkIn: new Date("2026-11-20T00:00:00Z"),
        checkOut: OWN.endDate,
        status: "in_progress",
      },
    });
    await sweepStatuses(NOW_BETWEEN);
    // 25 Nov began in Berlin (the home zone then) at 24 Nov 23:00Z; New York would say 05:00Z.
    expect((await prisma.lodgingStay.findUniqueOrThrow({ where: { id: stay.id } })).status).toBe(
      "completed"
    );
  });

  it("the cruise sweep begins a day on its first port's clock, not the profile's", async () => {
    await prisma.userSettings.create({
      data: { userId, data: { display: { timezone: "Europe/Berlin" } } },
    });
    const cruise = await prisma.cruise.create({
      data: {
        userId,
        status: "scheduled",
        startDate: new Date("2026-12-05T00:00:00Z"),
        endDate: new Date("2026-12-12T00:00:00Z"),
        stops: {
          create: [
            { dayNumber: 1, stopZone: "Pacific/Honolulu", stopDate: new Date("2026-12-05") },
            { dayNumber: 8, stopZone: "Pacific/Honolulu", stopDate: new Date("2026-12-12") },
          ],
        },
      },
    });
    // 05:00Z on 5 Dec: begun on Berlin's clock (since 4 Dec 23:00Z), not yet in Honolulu (10:00Z).
    const early = new Date("2026-12-05T05:00:00Z");
    setClockForTests(early);
    await sweepStatuses(early);
    const status = async () =>
      (await prisma.cruise.findUniqueOrThrow({ where: { id: cruise.id } })).status;
    expect(await status()).toBe("scheduled");
    const later = new Date("2026-12-05T11:00:00Z");
    setClockForTests(later);
    await sweepStatuses(later);
    expect(await status()).toBe("in_progress");
  });
});
