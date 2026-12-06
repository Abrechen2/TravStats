import { prisma } from "../../db";
import { haversineKm } from "../../shared/geo/haversine";
import { now as clockNow } from "../../shared/time/clock";
import { serializeTime, type TimeValue } from "../../shared/time/wire";
import { TO_AIRPORT_WINDOW_MS } from "../../shared/flightPhase";

/**
 * The way to the airport (spec 2026-12-06-app-follows-server, S1c): `progress` and
 * `etaAtAirport` of a flight in phase `toAirport`, from the account's latest TravTrack fix, so
 * the Companion draws a bar and a time without a position or speed calculation of its own.
 * Straight-line distance, deliberately simple: a road or rail route is longer, so the ETA reads
 * optimistic. The clock is the injected one.
 */
export const FIX_FRESH_MS = 15 * 60_000;
/** Within this of the airport the traveller is there: progress 1. */
export const AT_AIRPORT_KM = 0.5;
/** Below this the account is not on its way anywhere: no speed, so no ETA. */
export const MIN_MOVING_MPS = 1;
/** A speed from two fixes needs them this far apart, or GPS jitter reads as motion. */
export const MIN_SPEED_BASELINE_MS = 2 * 60_000;

export interface ToAirportFields {
  progress: number | null;
  etaAtAirport: TimeValue | null;
}

export const NO_TO_AIRPORT: ToAirportFields = { progress: null, etaAtAirport: null };

interface Fix {
  origin?: string;
  t: Date;
  lat: number;
  lon: number;
  speedMps: number | null;
}

const FIX_SELECT = { origin: true, t: true, lat: true, lon: true, speedMps: true } as const;

export interface ToAirportFlight {
  phase: string | null;
  depLat?: number | null;
  depLon?: number | null;
  times: { departure: TimeValue | null };
}

async function fieldsFor(
  userId: string,
  flight: ToAirportFlight,
  latest: Fix,
  nowMs: number
): Promise<ToAirportFields> {
  const dep = flight.times.departure;
  if (flight.depLat == null || flight.depLon == null || !dep) return NO_TO_AIRPORT;
  const airport = { lat: flight.depLat, lon: flight.depLon };
  const dNow = haversineKm(latest, airport);
  if (dNow <= AT_AIRPORT_KM)
    return { progress: 1, etaAtAirport: serializeTime(new Date(nowMs), dep.zone) };

  // Progress against where the traveller was when the window opened (the earliest fix in it).
  const windowStart = new Date(Date.parse(dep.utc) - TO_AIRPORT_WINDOW_MS);
  const first = await prisma.travTrackPoint.findFirst({
    where: { userId, t: { gte: windowStart, lte: latest.t } },
    orderBy: [{ t: "asc" }, { seq: "asc" }],
    select: FIX_SELECT,
  });
  const dStart = Math.max(first ? haversineKm(first, airport) : dNow, dNow);
  const progress = Math.round((1 - dNow / dStart) * 1000) / 1000;

  let speed =
    latest.speedMps !== null && latest.speedMps >= MIN_MOVING_MPS ? latest.speedMps : null;
  if (speed === null && (latest.speedMps === null || latest.speedMps === undefined)) {
    const earlier = await prisma.travTrackPoint.findFirst({
      where: {
        userId,
        // One source only: fixes of two devices kilometres apart are no movement.
        ...(latest.origin ? { origin: latest.origin } : {}),
        t: {
          gte: new Date(nowMs - FIX_FRESH_MS),
          lte: new Date(latest.t.getTime() - MIN_SPEED_BASELINE_MS),
        },
      },
      orderBy: [{ t: "desc" }, { seq: "desc" }],
      select: FIX_SELECT,
    });
    if (earlier) {
      const mps =
        (haversineKm(earlier, latest) * 1000) / ((latest.t.getTime() - earlier.t.getTime()) / 1000);
      if (mps >= MIN_MOVING_MPS) speed = mps;
    }
  }
  if (speed === null) return { progress, etaAtAirport: null };
  const etaMs = nowMs + ((dNow * 1000) / speed) * 1000;
  return { progress, etaAtAirport: serializeTime(new Date(etaMs), dep.zone) };
}

/**
 * `progress` and `etaAtAirport` on every flight in phase `toAirport`; null on the rest, and on a
 * `toAirport` flight without a fix of at most 15 minutes old. One latest-fix read per request.
 */
export async function withToAirport<T extends ToAirportFlight>(
  userId: string,
  flights: readonly T[]
): Promise<Array<T & ToAirportFields>> {
  if (!flights.some((f) => f.phase === "toAirport")) {
    return flights.map((f) => ({ ...f, ...NO_TO_AIRPORT }));
  }
  const nowMs = clockNow().getTime();
  const latest = await prisma.travTrackPoint.findFirst({
    where: { userId, t: { gte: new Date(nowMs - FIX_FRESH_MS), lte: new Date(nowMs) } },
    orderBy: [{ t: "desc" }, { seq: "desc" }],
    select: FIX_SELECT,
  });
  return Promise.all(
    flights.map(async (f) => ({
      ...f,
      ...(f.phase === "toAirport" && latest
        ? await fieldsFor(userId, f, latest, nowMs)
        : NO_TO_AIRPORT),
    }))
  );
}
