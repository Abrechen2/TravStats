import type { Prisma } from "../../prisma";
import { prisma } from "../../db";
import { datedPresence, stayPresence, visitPresence } from "../../shared/tripSuggestionRules";
import { ROW_CAP, type Loaded } from "./loadTransport";
import { daysBetween, storedDay } from "./time";
import { firstVertex, recordedDay } from "../tour/tourDay";
import type { PlaceContext, PresenceEntry, PresencePoint } from "./types";

/**
 * Stays, place visits, roadtrips, standalone tours and accepted photo journeys
 * as presence entries — everything that puts the user on the ground somewhere.
 *
 * These carry dates, not instants, so their points sort at conventional hours
 * (see `PresencePoint.hour`). An entry without a coordinate cannot say where the
 * user was and is left out rather than guessed.
 */

export async function loadStays(userId: string): Promise<Loaded> {
  const rows = await prisma.lodgingStay.findMany({
    where: { userId, checkIn: { not: null } },
    orderBy: [{ checkIn: "asc" }, { id: "asc" }],
    take: ROW_CAP + 1,
    select: {
      id: true,
      tripId: true,
      status: true,
      bookingId: true,
      purpose: true,
      checkIn: true,
      checkOut: true,
      datePrecision: true,
      nights: true,
      lodging: {
        select: { name: true, city: true, country: true, lat: true, lon: true, visited: true },
      },
    },
  });
  const entries: PresenceEntry[] = [];
  for (const row of rows.slice(0, ROW_CAP)) {
    const { lodging } = row;
    if (lodging.lat === null || lodging.lon === null || !row.checkIn) continue;
    const state = stayPresence(row, lodging.visited);
    if (state === "excluded") continue;
    const startDay = storedDay(row.checkIn);
    const endDay = row.checkOut ? storedDay(row.checkOut) : startDay;
    const at = { lat: lodging.lat, lon: lodging.lon };
    const points: PresencePoint[] =
      endDay > startDay
        ? [
            { ...at, day: startDay, hour: 15 },
            { ...at, day: endDay, hour: 10 },
          ]
        : [{ ...at, day: startDay, hour: 15 }];
    entries.push({
      key: `lodging:${row.id}`,
      domain: "lodging",
      id: row.id,
      tripId: row.tripId,
      linkable: true,
      state,
      startDay,
      endDay,
      points,
      nights: daysBetween(startDay, endDay),
      label: lodging.name,
      city: lodging.city,
      country: lodging.country,
      bookingId: row.bookingId,
      purpose: row.purpose,
    });
  }
  return { entries, truncated: rows.length > ROW_CAP };
}

export async function loadPlaceVisits(
  userId: string
): Promise<Loaded & { places: PlaceContext[] }> {
  const [visits, places] = await Promise.all([
    prisma.placeVisit.findMany({
      where: { userId, visitedAt: { not: null } },
      orderBy: [{ visitedAt: "asc" }, { id: "asc" }],
      take: ROW_CAP + 1,
      select: {
        id: true,
        tripId: true,
        visitedAt: true,
        purpose: true,
        place: {
          select: { name: true, city: true, country: true, lat: true, lon: true, category: true },
        },
      },
    }),
    prisma.place.findMany({
      where: { userId },
      orderBy: { id: "asc" },
      take: ROW_CAP + 1,
      select: {
        id: true,
        name: true,
        lat: true,
        lon: true,
        visits: { select: { visitedAt: true } },
      },
    }),
  ]);
  const entries: PresenceEntry[] = [];
  for (const row of visits.slice(0, ROW_CAP)) {
    if (!row.visitedAt) continue;
    // Written as a wall clock by the web and as an instant by the Companion;
    // the date is kept either way (ADR 0002, Q4).
    const day = storedDay(row.visitedAt);
    entries.push({
      key: `place:${row.id}`,
      domain: "place",
      id: row.id,
      tripId: row.tripId,
      linkable: true,
      state: visitPresence(row) === "happened" ? "happened" : "planned",
      startDay: day,
      endDay: day,
      points: [{ lat: row.place.lat, lon: row.place.lon, day, hour: 12 }],
      nights: [],
      label: row.place.name,
      city: row.place.city,
      country: row.place.country,
      purpose: row.purpose,
      placeCategory: row.place.category,
    });
  }
  return {
    entries,
    places: places.slice(0, ROW_CAP).map((p) => ({
      id: p.id,
      name: p.name,
      lat: p.lat,
      lon: p.lon,
      visitDays: p.visits.flatMap((v) => (v.visitedAt ? [storedDay(v.visitedAt)] : [])),
    })),
    truncated: visits.length > ROW_CAP || places.length > ROW_CAP,
  };
}

/**
 * Roadtrips and standalone tours. A roadtrip is always linkable; a tour is
 * linkable when it is a single-day tour (owner decision 2026-09-26: day tours
 * join the trip they happened on). A multi-day tour stays presence only. Tours
 * already on a trip are not loaded at all — they are that trip's, and are
 * never moved.
 */
export async function loadRoutes(
  userId: string,
  today: string,
  kinds: { roadtrip: boolean; tour: boolean } = { roadtrip: true, tour: true }
): Promise<Loaded> {
  // Each kind follows its own domain: a tour is the `tour` domain since 2026-11-09, so an
  // account with tours switched off is never offered one (rc.45, once tours left beta).
  const or: Prisma.TripRouteWhereInput[] = [
    ...(kinds.roadtrip ? [{ kind: "roadtrip" }] : []),
    ...(kinds.tour ? [{ kind: "tour", tripId: null }] : []),
  ];
  if (or.length === 0) return { entries: [], truncated: false };
  const rows = await prisma.tripRoute.findMany({
    where: { userId, OR: or },
    orderBy: { id: "asc" },
    take: ROW_CAP + 1,
    select: {
      id: true,
      tripId: true,
      kind: true,
      name: true,
      tourDate: true,
      purpose: true,
      stops: {
        where: { lat: { not: null }, lon: { not: null }, viaPoint: false },
        orderBy: { routeOrderIdx: "asc" },
        select: {
          title: true,
          startDate: true,
          endDate: true,
          lat: true,
          lon: true,
          overnight: true,
        },
      },
      tracks: {
        orderBy: { startedAt: "asc" },
        take: 1,
        select: { startedAt: true, geometry: true },
      },
    },
  });
  const entries: PresenceEntry[] = [];
  for (const row of rows.slice(0, ROW_CAP)) {
    const points: PresencePoint[] = [];
    const nights: string[] = [];
    // A day tour's points carry no dates of their own: the tour's day places
    // them, or its recording's day where none is set (acceptance D2).
    const tourDay = row.kind === "tour" ? dayOfTour(row) : null;
    for (const stop of row.stops) {
      if (!tourDay && !stop.startDate) continue;
      // A station's dates are local wall clocks (ADR 0002: fake UTC), so the
      // stored day is the place's day.
      const start = tourDay?.day ?? storedDay(stop.startDate as Date);
      const end = !tourDay && stop.endDate ? storedDay(stop.endDate) : start;
      const last = end > start ? end : start;
      const at = { lat: stop.lat as number, lon: stop.lon as number };
      points.push({ ...at, day: start, hour: 12 });
      if (last !== start) points.push({ ...at, day: last, hour: 10 });
      if (row.kind === "roadtrip") {
        const slept = daysBetween(start, last);
        nights.push(...(slept.length > 0 ? slept : stop.overnight ? [start] : []));
      }
    }
    // A recording with no points: where it started is where the tour was.
    const recordedAt = tourDay && points.length === 0 ? firstVertex(row.tracks[0]?.geometry) : null;
    if (tourDay && recordedAt) points.push({ ...recordedAt, day: tourDay.day, hour: 12 });
    if (points.length === 0) continue;
    const days = points.map((p) => p.day).sort();
    const roadtrip = row.kind === "roadtrip";
    const startDay = days[0];
    const endDay = days[days.length - 1];
    entries.push({
      key: `${roadtrip ? "roadtrip" : "tour"}:${row.id}`,
      domain: roadtrip ? "roadtrip" : "tour",
      id: row.id,
      tripId: row.tripId,
      linkable: roadtrip || startDay === endDay,
      state: datedPresence(endDay, today) === "happened" ? "happened" : "planned",
      startDay,
      endDay,
      points: [...points].sort((a, b) => a.day.localeCompare(b.day) || a.hour - b.hour),
      nights,
      label: row.name,
      city: row.stops[row.stops.length - 1]?.title ?? null,
      country: null,
      purpose: row.purpose,
      ...(tourDay?.zoneUnknown ? { zoneUnknown: true } : {}),
    });
  }
  return { entries, truncated: rows.length > ROW_CAP };
}

/**
 * The day a day tour happened: the day the user set, else the local day its
 * first recording started at the place it started. A recording whose place has
 * no known zone falls to its UTC day, flagged as such (ADR 0002), never passed
 * off as the local one.
 */
function dayOfTour(row: {
  tourDate: Date | null;
  tracks: { startedAt: Date; geometry: unknown }[];
}): { day: string; zoneUnknown: boolean } | null {
  if (row.tourDate) return { day: storedDay(row.tourDate), zoneUnknown: false };
  const track = row.tracks[0];
  if (!track) return null;
  const local = recordedDay(track.startedAt, track.geometry);
  return local
    ? { day: local, zoneUnknown: false }
    : { day: storedDay(track.startedAt), zoneUnknown: true };
}

/**
 * Photo journeys the user accepted without recording anything from them — the
 * answer "yes, I was there" with no entry behind it. Presence only. One that
 * created a trip, visit or stay is already present through that entry.
 */
export async function loadAcceptedPhotoJourneys(userId: string): Promise<Loaded> {
  const rows = await prisma.photoJourney.findMany({
    where: {
      userId,
      status: "accepted",
      createdTripId: null,
      createdPlaceVisitId: null,
      createdLodgingStayId: null,
    },
    orderBy: { startDate: "asc" },
    take: ROW_CAP + 1,
    select: {
      id: true,
      startDate: true,
      endDate: true,
      lat: true,
      lon: true,
      city: true,
      countryName: true,
      nights: true,
    },
  });
  const entries = rows.slice(0, ROW_CAP).map((row): PresenceEntry => {
    // Photo times are instants and a journey stores no zone: its days are UTC
    // days, flagged as such rather than passed off as local ones.
    const startDay = storedDay(row.startDate);
    const endDay = storedDay(row.endDate);
    return {
      key: `photo:${row.id}`,
      domain: "photo",
      id: row.id,
      tripId: null,
      linkable: false,
      state: "happened",
      startDay,
      endDay,
      points: [
        { lat: row.lat, lon: row.lon, day: startDay, hour: 12 },
        { lat: row.lat, lon: row.lon, day: endDay, hour: 12 },
      ],
      nights: row.nights && row.nights > 0 ? daysBetween(startDay, endDay) : [],
      label: row.city ?? row.countryName ?? "",
      city: row.city,
      country: row.countryName,
      zoneUnknown: true,
    };
  });
  return { entries, truncated: rows.length > ROW_CAP };
}
