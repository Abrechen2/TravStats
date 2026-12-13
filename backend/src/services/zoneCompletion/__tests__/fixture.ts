import { prisma } from "../../../db";
import { zoneClock } from "../collect";

/**
 * Rows of every classification the zone completion meets, written the way the app (or an old
 * import) left them. Invented places and times only — no real booking or person.
 */

// The fixtures are dated 2027; the card skips what is still ahead, so these suites run "after" them.
zoneClock.today = () => "2099-12-31";

export const d = (iso: string): Date => new Date(iso);

const BERLIN = { lat: 52.52, lon: 13.405 };
const PARIS = { lat: 48.8566, lon: 2.3522 };
const ROME = { lat: 41.9, lon: 12.5 };
const OSLO = { lat: 59.91, lon: 10.75 };

export async function createUser(username: string): Promise<string> {
  const user = await prisma.user.create({ data: { username, passwordHash: "x" } });
  return user.id;
}

export async function createMixedFixture(userId: string): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  const flight = (data: Record<string, unknown>) =>
    prisma.flight.create({ data: { userId, depLat: 0, depLon: 0, arrLat: 0, arrLon: 0, ...data } });

  // A real UTC flight whose departure zone an old write path left empty (zone audit gap 5).
  ids.fUtc = (
    await flight({
      depIata: "XFR",
      depLat: 50.03,
      depLon: 8.57,
      arrIata: "XNY",
      arrLat: 40.64,
      arrLon: -73.78,
      departureTime: d("2027-05-02T08:00:00.000Z"),
      arrivalTime: d("2027-05-02T16:00:00.000Z"),
      arrTimezone: "America/New_York",
    })
  ).id;
  // Wall clock stored as UTC, zone present: the tag is unreliable, so it is only listed.
  ids.fFake = (
    await flight({
      depIata: "XTK",
      depLat: 35.76,
      depLon: 140.39,
      arrIata: "XFR",
      arrLat: 50.03,
      arrLon: 8.57,
      departureTime: d("2027-04-01T11:00:00.000Z"),
      arrivalTime: d("2027-04-01T16:00:00.000Z"),
      depTimeSemantics: "LEGACY_FAKE_UTC",
      arrTimeSemantics: "LEGACY_FAKE_UTC",
      depTimezone: "Asia/Tokyo",
      arrTimezone: "Europe/Berlin",
    })
  ).id;
  ids.fDateOnly = (
    await flight({
      depLat: 50.03,
      depLon: 8.57,
      arrLat: 41.8,
      arrLon: 12.25,
      departureTime: d("2027-04-03T12:00:00.000Z"),
      arrivalTime: d("2027-04-03T12:00:00.000Z"),
      depTimeSemantics: "DATE_ONLY",
      arrTimeSemantics: "DATE_ONLY",
    })
  ).id;
  // No airport anyone knows, no coordinates: asked per entry.
  ids.fNoPlace = (
    await flight({
      depIata: "QQQ",
      arrIata: "QQR",
      departureTime: d("2027-04-05T08:00:00.000Z"),
      arrivalTime: d("2027-04-05T10:00:00.000Z"),
    })
  ).id;

  const hotel = await prisma.lodging.create({
    data: { userId, name: "Hotel Beispiel", ...BERLIN },
  });
  const nowhere = await prisma.lodging.create({ data: { userId, name: "Pension ohne Ort" } });
  const stay = (
    lodgingId: string,
    inDay: string,
    inTime: string | null,
    outDay: string,
    outTime: string | null
  ) =>
    prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId,
        checkIn: d(`${inDay}T00:00:00.000Z`),
        checkOut: d(`${outDay}T00:00:00.000Z`),
        checkInDate: d(`${inDay}T00:00:00.000Z`),
        checkOutDate: d(`${outDay}T00:00:00.000Z`),
        checkInTime: inTime,
        checkOutTime: outTime,
      },
    });
  ids.sWall = (await stay(hotel.id, "2027-03-10", "15:00", "2027-03-12", "11:00")).id;
  // 02:30 on the night Berlin springs forward does not exist: reported, never placed.
  ids.sGap = (await stay(hotel.id, "2027-03-28", "02:30", "2027-03-29", null)).id;
  // 02:30 on the night Berlin falls back happens twice: the earlier one, logged.
  ids.sRepeat = (await stay(hotel.id, "2027-10-31", "02:30", "2027-11-01", "10:00")).id;
  ids.sDay = (await stay(hotel.id, "2027-08-01", null, "2027-08-03", null)).id;
  ids.sNoPlace = (await stay(nowhere.id, "2027-09-01", "14:00", "2027-09-02", null)).id;

  const place = await prisma.place.create({ data: { userId, name: "Musée Beispiel", ...PARIS } });
  const visit = (data: Record<string, unknown>) =>
    prisma.placeVisit.create({ data: { userId, placeId: place.id, ...data } });
  // Web meaning: 10:00 on the place's clock as fake UTC, the instant 08:00Z (CEST).
  ids.vOk = (
    await visit({
      visitedAt: d("2027-06-01T10:00:00.000Z"),
      visitedAtUtc: d("2027-06-01T08:00:00.000Z"),
      visitedPrecision: "minute",
      writtenVia: "web",
    })
  ).id;
  ids.vNoInstant = (
    await visit({ visitedAt: d("2027-06-02T10:00:00.000Z"), visitedPrecision: "unknown" })
  ).id;
  ids.vConflict = (
    await visit({
      visitedAt: d("2027-06-03T10:00:00.000Z"),
      visitedAtUtc: d("2027-06-03T09:00:00.000Z"),
      writtenVia: "web",
    })
  ).id;

  const port = await prisma.port.create({
    data: { name: "Hafen Beispiel", ...OSLO, timezone: "Europe/Oslo" },
  });
  const cruise = await prisma.cruise.create({
    data: {
      userId,
      departurePortId: port.id,
      startDate: d("2027-07-01T00:00:00.000Z"),
      startDay: d("2027-07-01T00:00:00.000Z"),
    },
  });
  ids.cruise = cruise.id;
  ids.cStop = (
    await prisma.cruiseStop.create({
      data: {
        cruiseId: cruise.id,
        dayNumber: 1,
        portId: port.id,
        date: d("2027-07-01T00:00:00.000Z"),
        arrivalTime: d("2027-07-01T08:00:00.000Z"),
        departureTime: d("2027-07-01T17:00:00.000Z"),
      },
    })
  ).id;
  ids.cSea = (
    await prisma.cruiseStop.create({ data: { cruiseId: cruise.id, dayNumber: 2, isAtSea: true } })
  ).id;

  const trip = await prisma.trip.create({ data: { userId, name: "Reise Beispiel" } });
  ids.trip = trip.id;
  const stop = (data: Record<string, unknown>) =>
    prisma.tripStop.create({ data: { tripId: trip.id, title: "Halt", ...ROME, ...data } });
  ids.tStop = (await stop({ startDate: d("2027-05-05T09:00:00.000Z") })).id;
  ids.tStation = (await stop({ domain: "roadtrip", startDate: d("2027-05-06T00:00:00.000Z") })).id;
  ids.tAmbiguous = (
    await stop({ domain: "roadtrip", startDate: d("2027-05-07T10:30:00.000Z") })
  ).id;
  return ids;
}
