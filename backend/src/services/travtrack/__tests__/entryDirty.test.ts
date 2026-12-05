import { prisma } from "../../../db";
import { dbLogger } from "../../../utils/logger";
import { makeUser, storePoint, wipeTravTrack, makeFlight } from "./fixtures";

/**
 * ADR 0004 §7: a saved, edited or deleted flight, lodging stay or cruise stop is zone evidence,
 * so it marks the UTC days it covers, one before and eight after, dirty. Every write goes through
 * the `$allOperations` hook, so each operation is driven here.
 */

const PREFIX = "travtrack-entrydirty-";
const day = (iso: string) => iso.slice(0, 10);

describe("TravTrack — entry writes mark the travel days dirty", () => {
  let userId: string;
  let bareUserId: string;

  const dirty = async (id = userId) =>
    (
      await prisma.travTrackDirtyDay.findMany({ where: { userId: id }, orderBy: { day: "asc" } })
    ).map((r) => r.day.toISOString().slice(0, 10));
  const clear = () => prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
  /** The marked days run from one day before the first covered day to eight after the last. */
  const span = (first: string, last: string) => {
    const out: string[] = [];
    const end = Date.parse(`${last}T00:00:00Z`) + 8 * 86_400_000;
    for (let t = Date.parse(`${first}T00:00:00Z`) - 86_400_000; t <= end; t += 86_400_000) {
      out.push(new Date(t).toISOString().slice(0, 10));
    }
    return out;
  };

  const lodgingId = async () =>
    (await prisma.lodging.create({ data: { userId, name: "Hotel Krone", lat: 38.77, lon: -9.13 } }))
      .id;

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
    bareUserId = await makeUser(`${PREFIX}bare`);
  });

  beforeEach(async () => {
    await wipeTravTrack([userId, bareUserId]);
    await prisma.flight.deleteMany({ where: { userId: { in: [userId, bareUserId] } } });
    await prisma.lodging.deleteMany({ where: { userId } });
    await prisma.cruise.deleteMany({ where: { userId } });
    await prisma.trip.deleteMany({ where: { userId } });
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId: { in: [userId, bareUserId] } } });
    await storePoint(userId, { t: Date.parse("2026-01-01T00:00:00Z"), lat: 1, lon: 1 });
    await storePoint(userId, { t: Date.parse("2027-06-01T00:00:00Z"), lat: 1, lon: 1 });
    await clear();
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  it("saving a flight marks its days -1..+8", async () => {
    await prisma.flight.create({
      data: {
        userId,
        depIata: "LIS",
        arrIata: "JFK",
        depLat: 38.77,
        depLon: -9.13,
        arrLat: 40.64,
        arrLon: -73.78,
        flightNumber: "TP201",
        departureTime: new Date("2026-12-10T10:00:00Z"),
        arrivalTime: new Date("2026-12-10T18:00:00Z"),
      },
    });

    expect(await dirty()).toEqual(span("2026-12-10", "2026-12-10"));
  });

  it("moving a flight marks the old days and the new ones", async () => {
    const id = await makeFlight(userId);
    await clear();

    await prisma.flight.update({
      where: { id },
      data: { departureTime: new Date("2026-11-02T00:30:00Z") },
    });

    const days = await dirty();
    expect(days).toEqual(expect.arrayContaining(span("2026-10-12", "2026-10-12")));
    expect(days).toEqual(expect.arrayContaining(span("2026-11-02", "2026-11-02")));
  });

  it("an edit that touches no instant, zone or status marks nothing", async () => {
    const id = await makeFlight(userId);
    await clear();

    await prisma.flight.update({ where: { id }, data: { notes: "window seat" } });

    expect(await dirty()).toEqual([]);
  });

  it("deleting a flight marks its days", async () => {
    const id = await makeFlight(userId);
    await clear();

    await prisma.flight.delete({ where: { id } });

    expect(await dirty()).toEqual(span("2026-10-12", "2026-10-12"));
  });

  it("a bulk delete of flights marks the days of each", async () => {
    await makeFlight(userId);
    await clear();

    await prisma.flight.deleteMany({ where: { userId } });

    expect(await dirty()).toEqual(span("2026-10-12", "2026-10-12"));
  });

  it("a lodging stay marks every day from check-in to check-out, on create, update and delete", async () => {
    const stay = await prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId: await lodgingId(),
        checkInAt: new Date("2026-12-01T14:00:00Z"),
        checkOutAt: new Date("2026-12-20T08:00:00Z"),
      },
    });
    expect(await dirty()).toEqual(span("2026-12-01", "2026-12-20"));

    await clear();
    await prisma.lodgingStay.update({
      where: { id: stay.id },
      data: { stayZone: "Europe/Lisbon" },
    });
    expect(await dirty()).toEqual(span("2026-12-01", "2026-12-20"));

    await clear();
    await prisma.lodgingStay.deleteMany({ where: { id: stay.id } });
    expect(await dirty()).toEqual(span("2026-12-01", "2026-12-20"));
  });

  it("a cruise written with its stops, and a stop written alone, mark the stop days", async () => {
    const cruise = await prisma.cruise.create({
      data: {
        userId,
        startDate: new Date("2026-07-01T00:00:00Z"),
        status: "completed",
        stops: {
          create: [{ dayNumber: 1, isAtSea: true, date: new Date("2026-07-02T00:00:00Z") }],
        },
      },
    });
    expect(await dirty()).toEqual(span("2026-07-01", "2026-07-02"));

    await clear();
    const stop = await prisma.cruiseStop.create({
      data: {
        cruiseId: cruise.id,
        dayNumber: 2,
        isAtSea: true,
        date: new Date("2026-08-05T00:00:00Z"),
      },
    });
    expect(await dirty()).toEqual(span("2026-08-05", "2026-08-05"));

    await clear();
    await prisma.cruiseStop.update({
      where: { id: stop.id },
      data: { stopZone: "Europe/Lisbon" },
    });
    expect(await dirty()).toEqual(span("2026-08-05", "2026-08-05"));

    await clear();
    await prisma.cruiseStop.delete({ where: { id: stop.id } });
    expect(await dirty()).toEqual(span("2026-08-05", "2026-08-05"));
  });

  it("a trip's typed days (startDay/endDay) are evidence of kind trip: create, zone edit and delete mark them", async () => {
    const trip = await prisma.trip.create({
      data: {
        userId,
        name: "Karibik",
        startDay: new Date("2026-11-30T00:00:00Z"),
        endDay: new Date("2026-12-04T00:00:00Z"),
        startZone: "America/Puerto_Rico",
      },
    });
    expect(await dirty()).toEqual(span("2026-11-30", "2026-12-04"));

    await clear();
    await prisma.trip.update({ where: { id: trip.id }, data: { endZone: "America/Puerto_Rico" } });
    expect(await dirty()).toEqual(span("2026-11-30", "2026-12-04"));

    await clear();
    await prisma.trip.update({ where: { id: trip.id }, data: { name: "Karibik 2026" } });
    expect(await dirty()).toEqual([]);

    await prisma.trip.delete({ where: { id: trip.id } });
    expect(await dirty()).toEqual(span("2026-11-30", "2026-12-04"));
  });

  it("deleting a lodging marks the days of the stays it takes with it", async () => {
    const lodging = await lodgingId();
    await prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId: lodging,
        checkInAt: new Date("2026-12-01T14:00:00Z"),
        checkOutAt: new Date("2026-12-03T08:00:00Z"),
      },
    });
    await clear();

    await prisma.lodging.delete({ where: { id: lodging } });

    expect(await dirty()).toEqual(span("2026-12-01", "2026-12-03"));
  });

  it("a bulk delete without a where marks the days of every row it removes", async () => {
    await makeFlight(userId);
    await clear();

    await prisma.flight.deleteMany();

    expect(await dirty()).toEqual(span("2026-10-12", "2026-10-12"));
  });

  it("an entry dated 1900 and 2199 marks a bounded number of days, not centuries", async () => {
    await prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId: await lodgingId(),
        checkInAt: new Date("1900-02-01T00:00:00Z"),
        checkOutAt: new Date("2199-02-01T00:00:00Z"),
      },
    });

    // The account's one point is on 2026-01-01: nothing outside its range is worth marking.
    expect((await dirty()).length).toBeLessThanOrEqual(20);
  });

  it("a write inside a transaction is marked in it: a rollback leaves no marks", async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.flight.create({
          data: {
            userId,
            depIata: "LIS",
            arrIata: "JFK",
            depLat: 38.77,
            depLon: -9.13,
            arrLat: 40.64,
            arrLon: -73.78,
            flightNumber: "TP202",
            departureTime: new Date("2026-12-10T10:00:00Z"),
          },
        });
        throw new Error("rollback");
      })
    ).rejects.toThrow("rollback");

    expect(await dirty()).toEqual([]);
  });

  it("a status sweep over zero-match zones logs nothing and marks nothing; a live-to-live status flip marks nothing", async () => {
    const stay = await prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId: await lodgingId(),
        checkInAt: new Date("2026-12-01T14:00:00Z"),
        checkOutAt: new Date("2026-12-20T08:00:00Z"),
        stayZone: "Europe/Lisbon",
      },
    });
    await clear();
    const errors = jest.spyOn(dbLogger, "error");
    const warns = jest.spyOn(dbLogger, "warn");
    try {
      const none = await prisma.lodgingStay.updateMany({
        where: { stayZone: "Nowhere/Zone", status: { in: ["scheduled"] } },
        data: { status: "in_progress" },
      });
      expect(none.count).toBe(0);
      await prisma.lodgingStay.updateMany({
        where: { id: stay.id, status: "scheduled" },
        data: { status: "in_progress" },
      });
      expect(errors).not.toHaveBeenCalled();
      expect(warns).not.toHaveBeenCalled();
      expect(await dirty()).toEqual([]);

      // Cancelling (and un-cancelling) changes the evidence: still marked.
      await prisma.lodgingStay.updateMany({
        where: { id: stay.id },
        data: { status: "cancelled" },
      });
      expect(await dirty()).toEqual(span("2026-12-01", "2026-12-20"));
      await clear();
      await prisma.lodgingStay.updateMany({
        where: { id: stay.id },
        data: { status: "scheduled" },
      });
      expect(await dirty()).toEqual(span("2026-12-01", "2026-12-20"));
    } finally {
      errors.mockRestore();
      warns.mockRestore();
    }
  });

  it("an account without TravTrack points gets no dirty rows", async () => {
    await makeFlight(bareUserId);

    expect(await dirty(bareUserId)).toEqual([]);
    expect(day("2026-01-01")).toBe("2026-01-01");
  });
});
