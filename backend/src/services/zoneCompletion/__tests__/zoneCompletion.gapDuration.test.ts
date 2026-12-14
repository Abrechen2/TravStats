import { prisma } from "../../../db";
import { cruiseStopCandidates } from "../domains/cruiseStops";
import { stayCandidates } from "../domains/stays";
import { tripStopCandidates } from "../domains/tripStops";
import type { Candidate } from "../types";
import { createUser, d } from "./fixture";

/**
 * forgejo#447 findings 1-3: a start typed into Berlin's spring-forward gap (2027-03-28, 02:00-03:00
 * is skipped) with its end at 03:00 the same night. The gap's two answers read 02:30 as 00:30Z
 * ("earlier") or 01:30Z ("later"); the end is 01:00Z. The later answer puts the end 30 minutes
 * BEFORE the start, a negative stay. An answer whose end precedes its start is not offered, so
 * the one consistent reading is all the account can pick. Invented places and times only.
 */

const BERLIN = { lat: 52.52, lon: 13.405 };
const PORT = "Hafen Lueckenhalt";

const optionsOf = (candidates: Candidate[], rowId: string) =>
  (candidates.find((c) => c.rowId === rowId && c.part === "row")?.options ?? []).map((o) => o.key);

const durationsOf = (
  candidates: Candidate[],
  rowId: string,
  startKey: string,
  endKey: string
): number[] =>
  (candidates.find((c) => c.rowId === rowId && c.part === "row")?.options ?? []).map(
    (o) => (Date.parse(String(o.values[endKey])) - Date.parse(String(o.values[startKey]))) / 60_000
  );

describe("zone completion: a DST-gap answer never yields a negative duration (forgejo#447)", () => {
  let userId: string;

  beforeAll(async () => {
    userId = await createUser(`zc-gapdur-${Date.now()}`);
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
    await prisma.port.deleteMany({ where: { name: PORT } });
  });

  it("finding 1: a hotel stay from 02:30 to 03:00 offers only the reading with a positive duration", async () => {
    const hotel = await prisma.lodging.create({
      data: { userId, name: "Hotel Lueckenhaus", ...BERLIN },
    });
    const stay = await prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId: hotel.id,
        checkIn: d("2027-03-28T00:00:00.000Z"),
        checkInDate: d("2027-03-28T00:00:00.000Z"),
        checkInTime: "02:30",
        checkOut: d("2027-03-28T00:00:00.000Z"),
        checkOutDate: d("2027-03-28T00:00:00.000Z"),
        checkOutTime: "03:00",
      },
    });
    const candidates = await stayCandidates(userId);
    expect(optionsOf(candidates, stay.id)).toEqual(["zone:Europe/Berlin|gap:earlier"]);
    expect(durationsOf(candidates, stay.id, "checkInAt", "checkOutAt")).toEqual([30]);
  });

  it("finding 2: a cruise port call from 02:30 to 03:00 offers only the reading with a positive duration", async () => {
    const port = await prisma.port.create({
      data: { name: PORT, ...BERLIN, timezone: "Europe/Berlin" },
    });
    const cruise = await prisma.cruise.create({
      data: { userId, departurePortId: port.id, startDay: d("2027-03-27T00:00:00.000Z") },
    });
    const stop = await prisma.cruiseStop.create({
      data: {
        cruiseId: cruise.id,
        dayNumber: 2,
        portId: port.id,
        arrivalTime: d("2027-03-28T02:30:00.000Z"),
        departureTime: d("2027-03-28T03:00:00.000Z"),
      },
    });
    const candidates = await cruiseStopCandidates(userId);
    expect(optionsOf(candidates, stop.id)).toEqual(["zone:Europe/Berlin|gap:earlier"]);
    expect(durationsOf(candidates, stop.id, "arrivalUtc", "departureUtc")).toEqual([30]);
  });

  it("finding 3: a trip stop from 02:30 to 03:00 offers only the reading with a positive duration", async () => {
    const trip = await prisma.trip.create({ data: { userId, name: "Reise Lueckentest" } });
    const stop = await prisma.tripStop.create({
      data: {
        tripId: trip.id,
        title: "Halt in der Luecke",
        ...BERLIN,
        startDate: d("2027-03-28T02:30:00.000Z"),
        endDate: d("2027-03-28T03:00:00.000Z"),
      },
    });
    const candidates = await tripStopCandidates(userId);
    expect(optionsOf(candidates, stop.id)).toEqual(["zone:Europe/Berlin|gap:earlier"]);
    expect(durationsOf(candidates, stop.id, "startUtc", "endUtc")).toEqual([30]);
  });

  it("keeps both answers where neither inverts the stay (a gap start with a next-day end)", async () => {
    const hotel = await prisma.lodging.create({
      data: { userId, name: "Hotel Zweitag", ...BERLIN },
    });
    const stay = await prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId: hotel.id,
        checkIn: d("2027-03-28T00:00:00.000Z"),
        checkInDate: d("2027-03-28T00:00:00.000Z"),
        checkInTime: "02:30",
        checkOut: d("2027-03-29T00:00:00.000Z"),
        checkOutDate: d("2027-03-29T00:00:00.000Z"),
        checkOutTime: "11:00",
      },
    });
    expect(optionsOf(await stayCandidates(userId), stay.id)).toEqual([
      "zone:Europe/Berlin|gap:earlier",
      "zone:Europe/Berlin|gap:later",
    ]);
  });
});
