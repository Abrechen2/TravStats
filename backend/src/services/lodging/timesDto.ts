import { serializeTime, type LocalDateValue } from "../../shared/time/wire";
import { readDay } from "../timeModel/readDay";
import type { StayTimes } from "../../schemas/times";
import {
  deadlineDayFields,
  deadlineTimes,
  type DeadlineColumns,
} from "../deadlines/bookingDeadlines";

/**
 * A stay's `times` (ADR 0002 phase 4): the check-in/-out DAYS as the hotel
 * knew them, and — where the stay has a time and the hotel a zone — the
 * instants they begin and end.
 *
 * The days are read from the `DATE` columns (`check_in_date`, …) and go out as
 * `YYYY-MM-DD`, never as a UTC midnight a client could shift by its own zone.
 * A stay the backfill has not reached yet is read from its legacy anchor
 * (`readDay`).
 */
export interface StayTimeColumns extends DeadlineColumns {
  checkIn: Date | null;
  checkOut: Date | null;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  stayZone: string | null;
  datePrecision: string;
}

type DayPrecision = LocalDateValue["precision"];

/** `LodgingStay.date_precision` (DAY | MONTH | YEAR | NONE) in the wire's words; null = no date at all. */
function precisionOf(datePrecision: string): DayPrecision | null {
  switch (datePrecision) {
    case "MONTH":
      return "month";
    case "YEAR":
      return "year";
    case "NONE":
      return null;
    default:
      return "day";
  }
}

function stayDay(
  day: Date | null,
  legacy: Date | null,
  zone: string | null,
  precision: DayPrecision | null
): LocalDateValue | null {
  return precision === null ? null : readDay(day, legacy, zone, precision);
}

export function stayTimes(s: StayTimeColumns): StayTimes {
  const precision = precisionOf(s.datePrecision);
  return {
    checkIn: stayDay(s.checkInDate, s.checkIn, s.stayZone, precision),
    checkOut: stayDay(s.checkOutDate, s.checkOut, s.stayZone, precision),
    // Filled only with a zone (stayColumns.ts); the guard keeps a bad row honest.
    checkInAt: s.checkInAt && s.stayZone ? serializeTime(s.checkInAt, s.stayZone) : null,
    checkOutAt: s.checkOutAt && s.stayZone ? serializeTime(s.checkOutAt, s.stayZone) : null,
    ...deadlineTimes(s),
  };
}

/** The DAY deadline columns go out as `YYYY-MM-DD`, never as a JS midnight (forgejo#285). */
type DeadlineDays = { freeCancellationOn: string | null; paymentDueOn: string | null };
export type StayWithTimes<T> = Omit<T, keyof DeadlineDays> & DeadlineDays & { times: StayTimes };

export function withStayTimes<T extends StayTimeColumns>(s: T): StayWithTimes<T> {
  return { ...s, ...deadlineDayFields(s), times: stayTimes(s) };
}

/** A lodging with each of its stays carrying `times`. */
export function withLodgingStayTimes<S extends StayTimeColumns, T extends { stays: S[] }>(
  lodging: T
): T & { stays: Array<StayWithTimes<S>> } {
  return { ...lodging, stays: lodging.stays.map(withStayTimes) };
}

/**
 * Why a time the stay carries has no instant: the hotel has no position, so no
 * zone (code `TZ_UNRESOLVED`, the time-model refusal's own). The wall-clock
 * "HH:mm" stays stored and shown; the response names the fields instead of
 * letting the missing instant pass silently.
 */
export function stayTimeWarnings(s: {
  checkInTime: string | null;
  checkOutTime: string | null;
  checkInAt: Date | null;
  checkOutAt: Date | null;
}): { code: "TZ_UNRESOLVED"; field: "checkInTime" | "checkOutTime" }[] {
  const out: { code: "TZ_UNRESOLVED"; field: "checkInTime" | "checkOutTime" }[] = [];
  if (s.checkInTime && !s.checkInAt) out.push({ code: "TZ_UNRESOLVED", field: "checkInTime" });
  if (s.checkOutTime && !s.checkOutAt) out.push({ code: "TZ_UNRESOLVED", field: "checkOutTime" });
  return out;
}
