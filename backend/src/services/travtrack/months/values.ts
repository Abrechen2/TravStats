/**
 * The figures of TravTrack's monthly values (TravTrack plan L3, spec §10
 * point 5), read from the privacy-safe stretches only (`readSafe.ts`): what a
 * zone hides is gone before anything is counted, and a stretch is never
 * joined across a zone, a deleted span, a pause or a gap.
 *
 *   - Ground kilometres: the steps between consecutive vertices of a stretch,
 *     except a step in the air (either end inside one of the account's flight
 *     windows, or a point recorded for a flight), a step faster than
 *     500 km/h (a train is slower, a teleport or an unmarked flight is not),
 *     and a step touching a bad fix (`isBadFix`).
 *   - The UTC days the vertices fall on.
 *
 * Pure: no database, no clock.
 */
import { haversineKm } from "../../../shared/geo/haversine";
import type { FlightWindow } from "../../locationEvidence/anomaly";
import { isBadFix } from "../../locationEvidence/anomaly";
import type { StoredPoint } from "../../tripRecording/segments";
import { utcDayOf } from "../dirtyDays";

/** Faster than this a step is no ground travel (spec §10 point 5). */
export const MAX_GROUND_KMH = 500;

/** Whether a vertex was recorded in the air. */
export type InFlight = (point: StoredPoint) => boolean;

/** In the air: inside one of these windows (inclusive) or flagged so by `flagged`. */
export function inFlightBy(
  windows: readonly FlightWindow[],
  flagged: (point: StoredPoint) => boolean = () => false
): InFlight {
  return (p) => flagged(p) || windows.some(([from, to]) => p[0] >= from && p[0] <= to);
}

const fix = (p: StoredPoint) => ({ atMs: p[0], lat: p[1], lon: p[2], accuracyM: p[3] });

/** Each ground step of these stretches: its end's instant, its kilometres and the two fixes it joins. */
export function* groundSteps(
  stretches: readonly StoredPoint[][],
  inFlight: InFlight
): Generator<{ atMs: number; km: number; from: StoredPoint; to: StoredPoint }> {
  for (const stretch of stretches) {
    for (let i = 1; i < stretch.length; i++) {
      const a = stretch[i - 1];
      const b = stretch[i];
      const hours = (b[0] - a[0]) / 3_600_000;
      if (hours <= 0) continue;
      if (inFlight(a) || inFlight(b) || isBadFix(fix(a)) || isBadFix(fix(b))) continue;
      const step = haversineKm(fix(a), fix(b));
      if (step / hours > MAX_GROUND_KMH) continue;
      yield { atMs: b[0], km: step, from: a, to: b };
    }
  }
}

/** Ground kilometres of these stretches; a step in the air, too fast or from a bad fix adds nothing. */
export function groundKm(stretches: readonly StoredPoint[][], inFlight: InFlight): number {
  let km = 0;
  for (const step of groundSteps(stretches, inFlight)) km += step.km;
  return km;
}

/**
 * The ground kilometres per UTC day (the Statistik calendar, plan T5.3), added
 * into `into`: a step counts on the day its end falls on, and every day a
 * vertex falls on is present — a recorded day without movement is 0, a
 * measurement; a day without a vertex is absent, never 0.
 */
export function addGroundKmByDay(
  into: Map<string, number>,
  stretches: readonly StoredPoint[][],
  inFlight: InFlight,
  dayOf: DayOf = utcDayOf
): void {
  for (const day of vertexDays(stretches, dayOf)) if (!into.has(day)) into.set(day, 0);
  for (const step of groundSteps(stretches, inFlight)) {
    const day = dayOf(step.atMs);
    into.set(day, (into.get(day) ?? 0) + step.km);
  }
}

/** The day an instant belongs to: the UTC day, or the travel-local day from the cutover (ADR 0004). */
export type DayOf = (ms: number) => string;

/** The distinct days (`dayOf`, UTC by default) the stretches' vertices fall on. */
export function vertexDays(
  stretches: readonly StoredPoint[][],
  dayOf: DayOf = utcDayOf
): Set<string> {
  const days = new Set<string>();
  for (const stretch of stretches) for (const p of stretch) days.add(dayOf(p[0]));
  return days;
}

/** The days (`dayOf`, UTC by default) of `[fromMs, untilMs)` a span touches, clipped to the month. */
export function spanDays(
  span: { fromMs: number; untilMs: number },
  month: { fromMs: number; untilMs: number },
  dayOf: DayOf = utcDayOf
): string[] {
  const from = Math.max(span.fromMs, month.fromMs);
  const until = Math.min(span.untilMs, month.untilMs);
  const out = new Set<string>();
  // A step of an hour is finer than any zone's day edge, so no date between is missed.
  for (let ms = from; ms < until; ms += 3_600_000) out.add(dayOf(ms));
  if (until > from) out.add(dayOf(until - 1));
  return [...out];
}
