/**
 * `GET /stats/poster?year=` — the poster figures of one year, counted where the rules live.
 *
 * The Companion built these from `/cruises`, `/lodging` and `/places` rows
 * (`poster-year.ts`) and had to re-implement every counting rule to do it. Each body here asks the
 * server's own home for its question: a cruise sailed (`cruiseCounting`) and departed in the year,
 * its days clipped by `shared/cruiseDays.ts`; a stay counts once it is over (`lodgingCounting`),
 * year and nights from `resolveStayTiming`; a place visit counts when it has happened and happened
 * in the year on the place's own calendar (`placeCounting.visitCountsForYear`).
 *
 * Ties in a "top" go to the alphabetically first name, so the answer does not depend on row order.
 */
import { prisma } from "../../db";
import { countableCruiseWhere } from "../../shared/cruiseCounting";
import { cruiseDaysWithinYear } from "../../shared/cruiseDays";
import { classifyStay } from "../../shared/lodgingCounting";
import { resolveStayTiming } from "../../shared/lodgingTiming";
import { visitCountsForYear } from "../../shared/placeCounting";
import { now } from "../../shared/time/clock";
import type { PosterResponse } from "../../schemas/statsPoster";
import { cruiseLocalDay, loadCruiseDaysAboard } from "./cruiseDaysAboard";

type Sea = NonNullable<PosterResponse["sea"]>;
type Stay = NonNullable<PosterResponse["stay"]>;
type Place = NonNullable<PosterResponse["place"]>;

function bump(tally: Map<string, number>, key: string, by: number): void {
  if (key !== "") tally.set(key, (tally.get(key) ?? 0) + by);
}

/** Highest count wins, ties to the alphabetically first key; null on an empty or all-zero tally. */
function topOf(
  tally: ReadonlyMap<string, number>,
  labels?: ReadonlyMap<string, string>
): string | null {
  let best: string | null = null;
  let bestLabel = "";
  let bestCount = 0;
  for (const [key, count] of tally) {
    const label = labels?.get(key) ?? key;
    if (count > bestCount || (count === bestCount && best !== null && label < bestLabel)) {
      best = key;
      bestLabel = label;
      bestCount = count;
    }
  }
  return best === null ? null : (labels?.get(best) ?? best);
}

async function seaOf(userId: string, year: number): Promise<Sea | null> {
  const cruises = await prisma.cruise.findMany({
    where: { userId, ...countableCruiseWhere() },
    include: {
      ship: { select: { name: true } },
      stops: { include: { port: true } },
      legs: { select: { distanceKm: true } },
    },
  });
  const own = cruises.filter((c) => {
    const day = cruiseLocalDay(c.startDay, c.startDate);
    return day !== null && Number(day.slice(0, 4)) === year;
  });
  if (own.length === 0) return null;

  const ports = new Set<string>();
  const countries = new Set<string>();
  const portCalls = new Map<string, number>();
  const shipDays = new Map<string, number>();
  let atSea = 0;
  let km: number | null = null;
  for (const cruise of own) {
    const days = cruiseDaysWithinYear(
      cruiseLocalDay(cruise.startDay, cruise.startDate),
      cruiseLocalDay(cruise.endDay, cruise.endDate),
      year
    );
    bump(shipDays, (cruise.shipNameOverride || cruise.ship?.name) ?? "", days ?? 0);
    for (const leg of cruise.legs) {
      if (leg.distanceKm !== null) km = (km ?? 0) + leg.distanceKm;
    }
    for (const stop of cruise.stops) {
      if (stop.isAtSea) {
        atSea += 1;
        continue;
      }
      if (!stop.port) continue;
      ports.add(stop.port.unlocode?.toUpperCase() || `id:${stop.port.id}`);
      if (stop.port.country) countries.add(stop.port.country);
      bump(portCalls, (stop.port.city ?? stop.port.name).trim(), 1);
    }
  }
  return {
    cruises: own.length,
    // ONE answer for "days aboard in Y": the same loader as /stats/cruise, not these cruises alone.
    daysAboard: await loadCruiseDaysAboard(userId, year),
    ports: ports.size,
    countries: countries.size,
    atSea,
    km: km === null ? null : Math.round(km),
    ship: topOf(shipDays),
    topPort: topOf(portCalls),
  };
}

async function stayOf(userId: string, year: number): Promise<Stay | null> {
  const clock = now();
  const stays = await prisma.lodgingStay.findMany({
    where: { userId },
    select: {
      status: true,
      checkIn: true,
      checkOut: true,
      stayZone: true,
      datePrecision: true,
      nights: true,
      lodging: { select: { city: true, chainId: true } },
    },
  });
  const cityNights = new Map<string, number>();
  let count = 0;
  let nights = 0;
  let noChainNights = 0;
  let longest = 0;
  for (const stay of stays) {
    if (classifyStay(stay, clock) !== "visited") continue;
    const timing = resolveStayTiming(stay);
    if (!timing.canBucketByYear || timing.anchor === null) continue;
    if (timing.anchor.getUTCFullYear() !== year) continue;
    count += 1;
    nights += timing.nights;
    longest = Math.max(longest, timing.nights);
    if (stay.lodging.chainId === null) noChainNights += timing.nights;
    bump(cityNights, stay.lodging.city?.trim() ?? "", timing.nights);
  }
  if (count === 0) return null;
  return {
    stays: count,
    nights,
    cities: cityNights.size,
    noChainNights,
    longest,
    topCity: topOf(cityNights),
  };
}

async function placeOf(userId: string, year: number): Promise<Place | null> {
  const clock = now();
  const places = await prisma.place.findMany({
    where: { userId, visits: { some: {} } },
    select: {
      id: true,
      name: true,
      city: true,
      isoCountryCode: true,
      visits: { select: { visitedAt: true, visitedAtUtc: true, visitedZone: true } },
    },
  });
  const cityVisits = new Map<string, number>();
  const placeVisits = new Map<string, number>();
  const placeNames = new Map<string, string>();
  const countries = new Set<string>();
  let visits = 0;
  let placeCount = 0;
  for (const place of places) {
    const own = place.visits.filter((v) => visitCountsForYear(v, year, clock)).length;
    if (own === 0) continue;
    placeCount += 1;
    visits += own;
    bump(cityVisits, place.city?.trim() ?? "", own);
    // By identity: two places that share a name are two places, not one twice as visited.
    bump(placeVisits, place.id, own);
    placeNames.set(place.id, place.name);
    if (place.isoCountryCode) countries.add(place.isoCountryCode.toUpperCase());
  }
  if (placeCount === 0) return null;
  return {
    places: placeCount,
    visits,
    cities: cityVisits.size,
    countries: countries.size,
    topCity: topOf(cityVisits),
    topPlace: topOf(placeVisits, placeNames),
  };
}

export async function buildPosterYear(userId: string, year: number): Promise<PosterResponse> {
  const [sea, stay, place] = await Promise.all([
    seaOf(userId, year),
    stayOf(userId, year),
    placeOf(userId, year),
  ]);
  return { year, sea, stay, place };
}
