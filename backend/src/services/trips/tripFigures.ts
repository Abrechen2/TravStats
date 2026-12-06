import { prisma } from "../../db";
import { countableBusWhere } from "../../shared/busCounting";
import { countableCruiseWhere } from "../../shared/cruiseCounting";
import { countableFlightWhere } from "../../shared/flightCounting";
import { daysBetweenDates } from "../../shared/time/travelDay";
import { dayOf } from "../entryDay/entryDay";
import { loadTripDistance, type TripDistance } from "../trip/tripDistance";

/**
 * Figures the Companion used to add up from rows (spec 2026-12-06-app-follows-server, S1).
 * Counting rules are the domains' own `countable*Where` (flown/historical flights, finished
 * cruises, completed coach rides); an abstaining figure is null, never 0.
 */

/** What a trip consisted of: DISTINCT places its countable entries touched. */
export interface TripTally {
  airports: number;
  ports: number;
  busStops: number;
}

const distinct = (values: ReadonlyArray<string | null | undefined>): number =>
  new Set(values.map((v) => v?.trim().toLowerCase() ?? "").filter((v) => v !== "")).size;

export async function loadTripTally(userId: string, tripId: string): Promise<TripTally> {
  const scope = { userId, tripId };
  const [flights, stops, cruises, rides] = await Promise.all([
    prisma.flight.findMany({
      where: { ...scope, ...countableFlightWhere() },
      select: { depIata: true, arrIata: true },
    }),
    prisma.cruiseStop.findMany({
      where: {
        cruise: { ...scope, ...countableCruiseWhere() },
        isAtSea: false,
        portId: { not: null },
      },
      select: { portId: true },
    }),
    prisma.cruise.findMany({
      where: { ...scope, ...countableCruiseWhere() },
      select: { departurePortId: true, arrivalPortId: true },
    }),
    prisma.busJourney.findMany({
      where: { ...scope, ...countableBusWhere() },
      select: { depStationName: true, arrStationName: true },
    }),
  ]);
  return {
    airports: distinct(flights.flatMap((f) => [f.depIata, f.arrIata])),
    // The effective port sequence: the stops plus the departure and arrival ports (cruiseStats).
    ports: new Set(
      [
        ...stops.map((s) => s.portId),
        ...cruises.flatMap((c) => [c.departurePortId, c.arrivalPortId]),
      ].filter((id) => id !== null)
    ).size,
    busStops: distinct(rides.flatMap((r) => [r.depStationName, r.arrStationName])),
  };
}

/** `GET /trips/:id` extras: the distance fields (companion#85) plus the tally. */
export async function loadTripFigures(
  userId: string,
  tripId: string
): Promise<TripDistance & { tally: TripTally }> {
  const [distance, tally] = await Promise.all([
    loadTripDistance(userId, tripId),
    loadTripTally(userId, tripId),
  ]);
  return { ...distance, tally };
}

export interface TripStats {
  /** Trips counted: not cancelled, with a start and an end day. */
  count: number;
  /** Trips left out for want of dates — said, not silently dropped. */
  undated: number;
  /** Sum of the trips' lengths in calendar days (overlaps count twice: a measure of the frame). */
  totalDays: number | null;
  averageDays: number | null;
  longest: { id: string; name: string; days: number } | null;
}

/**
 * Trip statistics. `year` scopes by the year a trip STARTS in (the rule the domain rollups use,
 * `utils/stats/domainYear.ts`); no year = every trip.
 */
export async function loadTripStats(userId: string, year?: number): Promise<TripStats> {
  const trips = await prisma.trip.findMany({
    where: { userId, status: { not: "cancelled" } },
    select: { id: true, name: true, startDay: true, endDay: true, startDate: true, endDate: true },
    orderBy: { id: "asc" },
  });
  let undated = 0;
  const lengths: Array<{ id: string; name: string; days: number }> = [];
  for (const t of trips) {
    const start = dayOf(t.startDay) ?? dayOf(t.startDate);
    const end = dayOf(t.endDay) ?? dayOf(t.endDate);
    if (year !== undefined && start !== null && Number(start.slice(0, 4)) !== year) continue;
    if (!start || !end) {
      undated += 1;
      continue;
    }
    lengths.push({ id: t.id, name: t.name, days: Math.max(1, daysBetweenDates(start, end) + 1) });
  }
  const total = lengths.reduce((sum, t) => sum + t.days, 0);
  const longest = lengths.reduce<TripStats["longest"]>(
    (best, t) => (best === null || t.days > best.days ? t : best),
    null
  );
  return {
    count: lengths.length,
    undated,
    totalDays: lengths.length === 0 ? null : total,
    averageDays: lengths.length === 0 ? null : Math.round((total / lengths.length) * 10) / 10,
    longest,
  };
}
