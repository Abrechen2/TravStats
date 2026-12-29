import type { Trip } from "../types";

/** The only fields the rule reads — a test or a caller need not build a whole Trip. */
export type DatedTrip = Pick<Trip, "id" | "startDate" | "endDate">;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;

/** The calendar day of a date input value or an ISO timestamp, or null. */
export function dayOf(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = ISO_DAY.exec(value);
  return match ? match[0] : null;
}

/**
 * Does this trip's date range contain `day`? Both ends are inclusive: a flight
 * home on the last day of a trip belongs to it.
 *
 * A trip with no start date covers nothing — there is nowhere to place it. A
 * trip with a start but no end is open-ended (still running, or its end never
 * written down) and covers every day from its start on; with the exactly-one
 * rule in `tripIdForDate`, a later trip that does have a range simply makes the
 * answer ambiguous rather than wrong.
 */
export function tripCoversDate(trip: DatedTrip, day: string): boolean {
  const target = dayOf(day);
  const start = dayOf(trip.startDate);
  if (!target || !start) return false;
  const end = dayOf(trip.endDate);
  return target >= start && (end === null || target <= end);
}

export function tripsContainingDate<T extends DatedTrip>(trips: readonly T[], day: string): T[] {
  return trips.filter((trip) => tripCoversDate(trip, day));
}

/**
 * The trip a new entry dated `day` belongs to — but only when exactly one trip
 * covers that day. Two overlapping trips, or none, is an abstention: a guessed
 * trip the user has to notice and undo is worse than an empty select.
 */
export function tripIdForDate(trips: readonly DatedTrip[], day: string): string | null {
  const matches = tripsContainingDate(trips, day);
  return matches.length === 1 ? matches[0].id : null;
}

/**
 * How many days an entry's day lies outside a trip's own dates; 0 inside, null
 * when the trip has no dates to measure against. Mirrors the server's
 * `TRIP_LINK_REACH_DAYS` (`backend/src/shared/tripSuggestionRules.ts`): beyond
 * it a linked entry no longer counts for the trip's window (forgejo#469).
 */
export const TRIP_LINK_REACH_DAYS = 14;

const DAY_MS = 86_400_000;
const utcDay = (day: string): number => Date.parse(`${day}T00:00:00Z`);

export function daysOutsideTrip(
  trip: { startDate?: string | null; endDate?: string | null },
  day: string | null | undefined
): number | null {
  const target = dayOf(day);
  const start = dayOf(trip.startDate) ?? dayOf(trip.endDate);
  if (!target || !start) return null;
  // A trip with a start but no end is open-ended: it covers every later day (`tripCoversDate`).
  if (dayOf(trip.startDate) && !dayOf(trip.endDate)) {
    return target < start ? Math.round((utcDay(start) - utcDay(target)) / DAY_MS) : 0;
  }
  const end = dayOf(trip.endDate) ?? start;
  if (target < start) return Math.round((utcDay(start) - utcDay(target)) / DAY_MS);
  if (target > end) return Math.round((utcDay(target) - utcDay(end)) / DAY_MS);
  return 0;
}
