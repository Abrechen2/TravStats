/**
 * Single source of truth for "which of a cruise's days fall into a calendar year".
 *
 * A cruise is dated by two LOCAL days (ADR 0002/0004: `startDay` at the departure port,
 * `endDay` at the arrival port), and a day aboard is one of them, both ends inclusive
 * (the rule `calculateCruiseStats.totalCruiseDays` and `topShip` already use). A cruise over
 * New Year therefore splits: 30 Dec to 2 Jan is two days of one year and two of the next.
 *
 * Days are `YYYY-MM-DD` strings compared as calendar days, never as instants, so neither the
 * host's zone nor a port's offset can move a day across the year line (the 31 Dec 23:59 vs
 * 1 Jan 00:01 case lives in the day columns, not here).
 *
 * Server only, not mirrored: the Companion no longer counts these days itself.
 */

import { daysBetween } from "./time/localDate";

/** The cruise's local start and end day, or null when either end is unknown or reversed. */
export function cruiseDaySpan(
  startDay: string | null | undefined,
  endDay: string | null | undefined
): { start: string; end: string } | null {
  if (!startDay || !endDay || endDay < startDay) return null;
  return { start: startDay, end: endDay };
}

/**
 * Days of `[startDay, endDay]` inside `year`, inclusive. Null when the span is unknown
 * (abstention, never 0); 0 when it is known and does not touch the year.
 */
export function cruiseDaysWithinYear(
  startDay: string | null | undefined,
  endDay: string | null | undefined,
  year: number
): number | null {
  const span = cruiseDaySpan(startDay, endDay);
  if (span === null) return null;
  const yearStart = `${String(year).padStart(4, "0")}-01-01`;
  const yearEnd = `${String(year).padStart(4, "0")}-12-31`;
  const from = span.start > yearStart ? span.start : yearStart;
  const to = span.end < yearEnd ? span.end : yearEnd;
  if (to < from) return 0;
  return daysBetween(from, to) + 1;
}
