import { prisma } from "../../db";
import { countableCruiseWhere } from "../../shared/cruiseCounting";
import { countableFerryWhere, ferryYear } from "../../shared/ferryCounting";
import {
  classifyLodging,
  classifyStay,
  type LodgingCountState,
} from "../../shared/lodgingCounting";
import { classifyPlace, visitCountsForYear } from "../../shared/placeCounting";
import { now as clockNow } from "../../shared/time/clock";
import { startedIn } from "../../utils/stats/domainYear";
import type { VisibleDomains } from "../domainVisibility";
import { selectFurthestPoints, type FurthestPoint, type FurthestPoints } from "./furthestPoints";
import type { RecordFlightInput } from "./records";

/**
 * Loads each domain's located points by that domain's own counting rule and
 * hands them to the pure selection. Flights are the rows `/stats/records`
 * already loaded (same year scope, same rule); the other domains are read here
 * and only when the account has them switched on. Year scope is the one each
 * domain already uses: a cruise by its start, a stay by its check-in, a ferry
 * by its departure day, a place by a visit inside the year.
 */

function airportPoints(flights: readonly RecordFlightInput[]): FurthestPoint[] {
  const out: FurthestPoint[] = [];
  for (const f of flights) {
    if (typeof f.depLat === "number" && typeof f.depLon === "number") {
      out.push({
        kind: "airport",
        source: { kind: "flight", id: f.id },
        lat: f.depLat,
        lon: f.depLon,
        name: null,
        ...(f.depIata ? { iata: f.depIata } : {}),
      });
    }
    if (typeof f.arrLat === "number" && typeof f.arrLon === "number") {
      out.push({
        kind: "airport",
        source: { kind: "flight", id: f.id },
        lat: f.arrLat,
        lon: f.arrLon,
        name: null,
        ...(f.arrIata ? { iata: f.arrIata } : {}),
      });
    }
  }
  return out;
}

async function cruisePortPoints(
  userId: string,
  year: number | undefined
): Promise<FurthestPoint[]> {
  const stops = await prisma.cruiseStop.findMany({
    where: {
      isAtSea: false,
      portId: { not: null },
      cruise: { userId, ...countableCruiseWhere(), ...startedIn("startDate", year) },
    },
    select: { cruiseId: true, port: { select: { name: true, lat: true, lon: true } } },
  });
  return stops.flatMap((s) =>
    s.port
      ? [
          {
            kind: "port" as const,
            lat: s.port.lat,
            lon: s.port.lon,
            name: s.port.name,
            source: { kind: "cruise" as const, id: s.cruiseId },
          },
        ]
      : []
  );
}

async function ferryPortPoints(userId: string, year: number | undefined): Promise<FurthestPoint[]> {
  const rides = await prisma.ferryJourney.findMany({
    where: { userId, ...countableFerryWhere() },
    select: {
      id: true,
      departureTime: true,
      arrivalTime: true,
      depTimezone: true,
      arrTimezone: true,
      depStationName: true,
      depLat: true,
      depLon: true,
      arrStationName: true,
      arrLat: true,
      arrLon: true,
    },
  });
  return rides
    .filter((r) => year === undefined || ferryYear(r) === year)
    .flatMap((r) => [
      {
        kind: "port" as const,
        source: { kind: "ferry" as const, id: r.id },
        lat: r.depLat,
        lon: r.depLon,
        name: r.depStationName,
      },
      {
        kind: "port" as const,
        source: { kind: "ferry" as const, id: r.id },
        lat: r.arrLat,
        lon: r.arrLon,
        name: r.arrStationName,
      },
    ]);
}

async function placePoints(userId: string, year: number | undefined): Promise<FurthestPoint[]> {
  const places = await prisma.place.findMany({
    where: { userId },
    select: {
      id: true,
      name: true,
      lat: true,
      lon: true,
      visited: true,
      visits: { select: { visitedAt: true, visitedAtUtc: true, visitedZone: true } },
    },
  });
  const now = clockNow();
  return places
    .filter(
      (p) =>
        classifyPlace(p) === "visited" &&
        (year === undefined || p.visits.some((v) => visitCountsForYear(v, year, now)))
    )
    .map((p) => ({ kind: "place" as const, lat: p.lat, lon: p.lon, name: p.name, refId: p.id }));
}

async function lodgingPoints(userId: string, year: number | undefined): Promise<FurthestPoint[]> {
  const lodgings = await prisma.lodging.findMany({
    where: { userId, lat: { not: null }, lon: { not: null } },
    select: {
      id: true,
      name: true,
      lat: true,
      lon: true,
      visited: true,
      stays: {
        select: { id: true, status: true, checkIn: true, checkOut: true, stayZone: true },
      },
    },
  });
  const now = clockNow();
  const lo = year === undefined ? null : Date.UTC(year, 0, 1);
  const hi = year === undefined ? null : Date.UTC(year + 1, 0, 1);
  return lodgings.flatMap((l) => {
    if (l.lat === null || l.lon === null) return [];
    const states: LodgingCountState[] = l.stays.map((s) => classifyStay(s, now));
    const inScope = l.stays
      .filter(
        (s, i) =>
          states[i] === "visited" &&
          (year === undefined ||
            (s.checkIn !== null && s.checkIn.getTime() >= lo! && s.checkIn.getTime() < hi!))
      )
      .sort(
        (a, b) =>
          (b.checkIn?.getTime() ?? 0) - (a.checkIn?.getTime() ?? 0) || (a.id < b.id ? -1 : 1)
      );
    const counts =
      year === undefined
        ? classifyLodging(l, states) === "visited"
        : l.visited && inScope.length > 0;
    if (!counts) return [];
    const stayId = inScope[0]?.id;
    return [
      {
        kind: "lodging" as const,
        lat: l.lat,
        lon: l.lon,
        name: l.name,
        refId: l.id,
        ...(stayId ? { stayId } : {}),
      },
    ];
  });
}

/** The airport's catalogue name, so the tile can say more than a code. */
async function airportName(iata: string): Promise<string | null> {
  const row = await prisma.airport.findFirst({
    where: { iata },
    select: { name: true },
    orderBy: { isClosed: "asc" },
  });
  return row?.name ?? null;
}

async function named(point: FurthestPoint | null): Promise<FurthestPoint | null> {
  if (point === null || point.kind !== "airport" || !point.iata) return point;
  return { ...point, name: await airportName(point.iata) };
}

export async function loadFurthestPoints(
  userId: string,
  year: number | undefined,
  flights: readonly RecordFlightInput[],
  visible: VisibleDomains
): Promise<FurthestPoints> {
  const groups = await Promise.all([
    // Only the legacy flight records are independent of domain visibility.
    visible.has("flight") ? airportPoints(flights) : [],
    visible.has("cruise") ? cruisePortPoints(userId, year) : [],
    visible.has("ferry") ? ferryPortPoints(userId, year) : [],
    visible.has("poi") ? placePoints(userId, year) : [],
    visible.has("lodging") ? lodgingPoints(userId, year) : [],
  ]);
  const { northernmost, southernmost } = selectFurthestPoints(groups.flat());
  const [n, s] = await Promise.all([named(northernmost), named(southernmost)]);
  return { northernmost: n, southernmost: s };
}
