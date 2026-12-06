import { prisma } from "../../db";
import { countableBusWhere } from "../../shared/busCounting";
import { countableCruiseWhere } from "../../shared/cruiseCounting";
import { countableFerryWhere } from "../../shared/ferryCounting";
import { countableFlightWhere } from "../../shared/flightCounting";
import { countableRailWhere } from "../../shared/railCounting";
import { calculateDistance } from "../../utils/geo";
import { now } from "../../shared/time/clock";
import { roadtripCountsIn } from "../../shared/tour/roadtripListScope";
import { ROADTRIP_LIST_SELECT } from "../roadtrip/roadtripList";
import { spanOf } from "../roadtrip/roadtripSummary";
import { drivenKm } from "../tour/tourDistance";

/**
 * A trip's distance, per mode and in total (companion#85).
 *
 * Every mode counts the legs its domain's shared counting rule counts —
 * completed rides, flown flights, finished cruises — so the figure a trip
 * shows is a subset of what the domain statistics already add up, never a
 * second opinion. Roadtrips count their ROAD legs only (`drivenKm`), and only once started: a ferry
 * or rail leg inside a roadtrip is, once linked, a ferry or rail journey of
 * the same trip and would otherwise be counted twice.
 *
 * Abstention is a result: a mode with no measured leg is null, not 0, and the
 * total is null when every mode is. Each mode is rounded to whole kilometres
 * and the total is the sum of the rounded modes, so the parts on screen add up
 * to the whole.
 */

export const TRIP_DISTANCE_MODES = [
  "flight",
  "rail",
  "bus",
  "ferry",
  "cruise",
  "roadtrip",
] as const;
export type TripDistanceMode = (typeof TRIP_DISTANCE_MODES)[number];

export interface TripDistance {
  totalDistanceKm: number | null;
  distanceByMode: Record<TripDistanceMode, number | null>;
}

/** Sum of the measured values, whole km; null when nothing was measured. */
const measuredSum = (values: ReadonlyArray<number | null | undefined>): number | null => {
  const measured = values.filter((v): v is number => typeof v === "number" && v > 0);
  return measured.length === 0 ? null : Math.round(measured.reduce((s, v) => s + v, 0));
};

/** Pure: assembles the response fields from the per-mode figures. */
export function composeTripDistance(byMode: Record<TripDistanceMode, number | null>): TripDistance {
  const known = Object.values(byMode).filter((v): v is number => v !== null);
  return {
    totalDistanceKm: known.length === 0 ? null : known.reduce((s, v) => s + v, 0),
    distanceByMode: byMode,
  };
}

/**
 * The distance of many trips in a constant number of queries (the trips list, forgejo#… S1): the
 * same rules as `loadTripDistance` over `tripId IN (…)`, grouped in memory / by `groupBy`, so a
 * page of 500 trips is six reads, not 3000.
 */
export async function loadTripDistances(
  userId: string,
  tripIds: readonly string[]
): Promise<Map<string, TripDistance>> {
  const out = new Map<string, TripDistance>();
  if (tripIds.length === 0) return out;
  const scope = { userId, tripId: { in: [...tripIds] } };
  const [flights, rail, bus, ferry, cruiseLegs, roadtrips] = await Promise.all([
    prisma.flight.findMany({
      where: { ...scope, ...countableFlightWhere() },
      select: { tripId: true, depLat: true, depLon: true, arrLat: true, arrLon: true },
    }),
    prisma.railJourney.groupBy({
      by: ["tripId"],
      where: { ...scope, ...countableRailWhere() },
      _sum: { distanceKm: true },
    }),
    prisma.busJourney.groupBy({
      by: ["tripId"],
      where: { ...scope, ...countableBusWhere() },
      _sum: { distanceKm: true },
    }),
    prisma.ferryJourney.groupBy({
      by: ["tripId"],
      where: { ...scope, ...countableFerryWhere() },
      _sum: { distanceKm: true },
    }),
    prisma.cruiseLeg.findMany({
      where: { cruise: { ...scope, ...countableCruiseWhere() } },
      select: { distanceKm: true, cruise: { select: { tripId: true } } },
    }),
    prisma.tripRoute.findMany({
      where: { userId, tripId: { in: [...tripIds] }, kind: "roadtrip" },
      select: { tripId: true, legs: ROADTRIP_LIST_SELECT.legs, stops: ROADTRIP_LIST_SELECT.stops },
    }),
  ]);
  const group = <T>(rows: readonly T[], key: (row: T) => string | null): Map<string, T[]> => {
    const byTrip = new Map<string, T[]>();
    for (const row of rows) {
      const id = key(row);
      if (id !== null) byTrip.set(id, [...(byTrip.get(id) ?? []), row]);
    }
    return byTrip;
  };
  const sums = (
    rows: ReadonlyArray<{ tripId: string | null; _sum: { distanceKm: number | null } }>
  ) => new Map(rows.map((r) => [r.tripId, r._sum.distanceKm]));
  const railSum = sums(rail);
  const busSum = sums(bus);
  const ferrySum = sums(ferry);
  const flightsBy = group(flights, (f) => f.tripId);
  const legsBy = group(cruiseLegs, (l) => l.cruise.tripId);
  const routesBy = group(roadtrips, (r) => r.tripId);
  for (const id of tripIds) {
    out.set(
      id,
      composeTripDistance({
        flight: measuredSum(
          (flightsBy.get(id) ?? []).map((f) =>
            calculateDistance(f.depLat, f.depLon, f.arrLat, f.arrLon)
          )
        ),
        rail: measuredSum([railSum.get(id)]),
        bus: measuredSum([busSum.get(id)]),
        ferry: measuredSum([ferrySum.get(id)]),
        cruise: measuredSum((legsBy.get(id) ?? []).map((l) => l.distanceKm)),
        roadtrip: measuredSum(
          (routesBy.get(id) ?? [])
            .filter((r) => roadtripCountsIn(spanOf(r.stops).startDate, null, now()))
            .map((r) => drivenKm(r.legs))
        ),
      })
    );
  }
  return out;
}

export async function loadTripDistance(userId: string, tripId: string): Promise<TripDistance> {
  const found = await loadTripDistances(userId, [tripId]);
  return found.get(tripId) as TripDistance;
}
