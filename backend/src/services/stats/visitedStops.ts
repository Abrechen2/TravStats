/**
 * Account-wide distinct ports and bus stops visited, for `GET /stats/hero` (beside `airports`).
 *
 * The Companion summed these per trip; a trip tally cannot see an entry outside a trip and counts
 * a terminal once per trip it appears on. These count over the whole account (or one `?year=`),
 * each in the year the entry LEFT on its own clock, with the same "did it happen" rules the other
 * figures use: sailed cruises (`countableCruiseWhere`), completed ferry and bus rides
 * (`countableFerryWhere`, `countableBusWhere`). A cancelled or still-planned entry is not a visit.
 *
 * A stop is its trimmed name: the catalogue gives a cruise port an id but a ferry or coach
 * terminal only a name, and the figure has to unite them. Sea days are not ports.
 */
import { prisma } from "../../db";
import { countableBusWhere, busYear } from "../../shared/busCounting";
import { countableCruiseWhere } from "../../shared/cruiseCounting";
import { countableFerryWhere, ferryYear } from "../../shared/ferryCounting";
import { cruiseLocalDay } from "./cruiseDaysAboard";

export interface VisitedStops {
  ports: number;
  busStops: number;
}

const nameOf = (value: string | null | undefined): string => value?.trim() ?? "";

function distinctCount(names: Iterable<string | null | undefined>): number {
  const seen = new Set<string>();
  for (const name of names) {
    const key = nameOf(name);
    if (key !== "") seen.add(key);
  }
  return seen.size;
}

const RIDE_SELECT = {
  depStationName: true,
  arrStationName: true,
  departureTime: true,
  arrivalTime: true,
  depTimezone: true,
  arrTimezone: true,
} as const;

export async function loadVisitedStops(
  userId: string,
  year: number | undefined
): Promise<VisitedStops> {
  const [cruises, ferries, buses] = await Promise.all([
    prisma.cruise.findMany({
      where: { userId, ...countableCruiseWhere() },
      select: {
        startDay: true,
        startDate: true,
        departurePort: { select: { name: true } },
        arrivalPort: { select: { name: true } },
        stops: {
          select: { isAtSea: true, unresolvedPortName: true, port: { select: { name: true } } },
        },
      },
    }),
    prisma.ferryJourney.findMany({
      where: { userId, ...countableFerryWhere() },
      select: RIDE_SELECT,
    }),
    prisma.busJourney.findMany({ where: { userId, ...countableBusWhere() }, select: RIDE_SELECT }),
  ]);

  const inYear = (day: number) => year === undefined || day === year;
  const portNames: Array<string | null | undefined> = [];
  for (const cruise of cruises) {
    const started = cruiseLocalDay(cruise.startDay, cruise.startDate);
    // A cruise with no date cannot be placed in a year, so a year request leaves it out.
    if (year !== undefined && (started === null || Number(started.slice(0, 4)) !== year)) continue;
    portNames.push(cruise.departurePort?.name, cruise.arrivalPort?.name);
    for (const stop of cruise.stops) {
      if (!stop.isAtSea) portNames.push(stop.port?.name ?? stop.unresolvedPortName);
    }
  }
  for (const ride of ferries) {
    if (inYear(ferryYear(ride))) portNames.push(ride.depStationName, ride.arrStationName);
  }
  const stopNames: Array<string | null | undefined> = [];
  for (const ride of buses) {
    if (inYear(busYear(ride))) stopNames.push(ride.depStationName, ride.arrStationName);
  }
  return { ports: distinctCount(portNames), busStops: distinctCount(stopNames) };
}
