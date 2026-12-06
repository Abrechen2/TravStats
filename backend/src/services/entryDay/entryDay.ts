import {
  tripDay,
  cruiseDay,
  daysBetweenDates,
  shiftDate,
  startOfDayMs,
  type CruiseStopDay,
} from "../../shared/time/travelDay";
import { resolveStayTiming } from "../../shared/lodgingTiming";
import { currentZoneOf } from "../travtrack/travelDay/current";

/**
 * The day of an ENTRY (a cruise, a roadtrip, a stay) and the countdown to one, for the
 * Companion's "heute" screens (spec 2026-12-06-app-follows-server, S1). Same semantics as
 * `trip.travelDay` (ADR 0004 §5, §9): `today` is the date on the wall where the person is,
 * DISPLAY ONLY — nothing here feeds a status or a count. The span rule is `tripDay`'s; this
 * file only decides whether the entry is under way and adds the stay's night.
 */
export interface EntryTravelDay {
  n: number;
  m: number;
  today: string;
  zone: string;
}

/** The date on the traveller's wall right now, and the zone it is read in. */
export interface TodayValue {
  date: string;
  zone: string;
}

const dayOf = (d: Date | null | undefined): string | null =>
  d ? d.toISOString().slice(0, 10) : null;

/** `today {date, zone}` for a response; `X-Client-Zone` is the device's zone now, display only. */
export async function todayFor(userId: string, clientZone: string | null): Promise<TodayValue> {
  const cur = await currentZoneOf(userId, { clientZone });
  return { date: cur.today, zone: cur.zone };
}

export interface DaySpan {
  /** First and last local day; the typed `*Day` column first, the legacy date second. */
  startDay: Date | null | undefined;
  endDay: Date | null | undefined;
  startDate?: Date | null;
  endDate?: Date | null;
}

function bounds(span: DaySpan): { start: string; end: string } | null {
  const start = dayOf(span.startDay) ?? dayOf(span.startDate);
  const end = dayOf(span.endDay) ?? dayOf(span.endDate);
  return start && end ? { start, end } : null;
}

/** `{n, m, today, zone}` while today lies in the span, else null; a span with no dates is null. */
export function entryTravelDay(
  span: DaySpan,
  today: TodayValue,
  stops?: readonly CruiseStopDay[]
): EntryTravelDay | null {
  const b = bounds(span);
  if (!b || today.date < b.start || today.date > b.end) return null;
  const base = tripDay({ startDate: b.start, endDate: b.end, today: today.date });
  if (!stops || stops.length === 0) return { ...base, today: today.date, zone: today.zone };
  // A cruise counts its own days (owner, 2026-09-19): the stop's `dayNumber`, not a list position.
  const n = cruiseDay([...stops], today.date) ?? base.n;
  const m = Math.max(base.m, n, ...stops.map((s) => s.dayNumber));
  return { n, m, today: today.date, zone: today.zone };
}

/**
 * A stay's night: night N of M while today is a night of the stay (check-in day .. the day before
 * check-out). Null on the check-out day itself and outside the stay — nobody sleeps that night.
 */
export function stayNight(span: DaySpan, today: TodayValue): { n: number; m: number } | null {
  const b = bounds(span);
  if (!b) return null;
  const m = daysBetweenDates(b.start, b.end);
  if (m < 1 || today.date < b.start || today.date >= b.end) return null;
  return { n: daysBetweenDates(b.start, today.date) + 1, m };
}

/**
 * How long a span is, from its stored first and last local day: `days` counts both ends (a
 * one-day span is 1), `nights` is the difference (a same-day span has 0 — a real answer). Null
 * for a span with an end missing or before its start: not derivable, never a made-up 0.
 */
export function spanLength(
  start: string | null | undefined,
  end: string | null | undefined
): { days: number; nights: number } | null {
  if (!start || !end) return null;
  const nights = daysBetweenDates(start, end);
  return nights < 0 ? null : { days: nights + 1, nights };
}

/**
 * Whole calendar days from `today` to the entry's first local day: 0 = starts today, 1 = tomorrow.
 * Null for an undated entry and for one that has already started — a countdown is for what is
 * still ahead; "under way" is `travelDay`'s question. Never 0 for "unknown".
 */
export function daysUntilDay(startDay: string | null | undefined, today: string): number | null {
  if (!startDay) return null;
  const d = daysBetweenDates(today, startDay);
  return d >= 0 ? d : null;
}

export { dayOf };

type CruiseDaySource = DaySpan & {
  stops: ReadonlyArray<{
    dayNumber: number;
    date: Date | null;
    stopDate: Date | null;
    isAtSea: boolean;
  }>;
};

/** A cruise's stops in the shape `cruiseDay` reads: the ONE mapping the row and `days7` share. */
export function cruiseStopDays(stops: CruiseDaySource["stops"]): CruiseStopDay[] {
  return stops.map((s) => ({
    date: dayOf(s.date) ?? "",
    stopDate: dayOf(s.stopDate),
    dayNumber: s.dayNumber,
    isAtSea: s.isAtSea,
  }));
}

/** `travelDay` and `daysUntil` of a cruise row (additive fields of GET /cruises, /cruises/:id). */
export function cruiseDayFields(
  cruise: CruiseDaySource,
  today: TodayValue
): { travelDay: EntryTravelDay | null; daysUntil: number | null; nights: number | null } {
  const stops = cruiseStopDays(cruise.stops);
  const start = dayOf(cruise.startDay) ?? dayOf(cruise.startDate);
  return {
    travelDay: entryTravelDay(cruise, today, stops),
    daysUntil: daysUntilDay(start, today.date),
    nights: spanLength(start, dayOf(cruise.endDay) ?? dayOf(cruise.endDate))?.nights ?? null,
  };
}

/**
 * A stay's total nights by the counting home (`shared/lodgingTiming.ts`): the day span where both
 * days are exact, else the explicit count, else null — `resolveStayTiming` answers 0 for "nobody
 * knows", and a 0 would pass for a same-day stay.
 */
function stayNights(stay: {
  checkIn: Date | null;
  checkOut: Date | null;
  datePrecision?: string;
  nights?: number | null;
}): number | null {
  const t = resolveStayTiming({
    checkIn: stay.checkIn,
    checkOut: stay.checkOut,
    datePrecision: stay.datePrecision ?? "DAY",
    nights: stay.nights ?? null,
  });
  return t.nightsKnown ? t.nights : null;
}

/** `travelDay`, `night`, `nights` and `daysUntil` of a lodging stay row. */
export function stayDayFields(
  stay: {
    checkInDate: Date | null;
    checkOutDate: Date | null;
    checkIn: Date | null;
    checkOut: Date | null;
    datePrecision?: string;
    /** The stored explicit count, for a stay whose dates cannot supply one. */
    nights?: number | null;
  },
  today: TodayValue
): {
  travelDay: EntryTravelDay | null;
  night: { n: number; m: number } | null;
  nights: number | null;
  daysUntil: number | null;
} {
  const span: DaySpan = {
    startDay: stay.checkInDate,
    endDay: stay.checkOutDate,
    startDate: stay.checkIn,
    endDate: stay.checkOut,
  };
  return {
    travelDay: entryTravelDay(span, today),
    night: stayNight(span, today),
    nights: stayNights(stay),
    daysUntil: daysUntilDay(dayOf(stay.checkInDate) ?? dayOf(stay.checkIn), today.date),
  };
}

/** A lodging whose stays each carry `travelDay`, `night` and `daysUntil`. */
export function withStayDays<
  S extends Parameters<typeof stayDayFields>[0],
  T extends { stays: S[] },
>(lodging: T, today: TodayValue) {
  return {
    ...lodging,
    stays: lodging.stays.map((stay) => ({ ...stay, ...stayDayFields(stay, today) })),
  };
}

/** `travelDay` and `daysUntil` of a span given as ISO instants (a roadtrip's station span). */
export function isoSpanDayFields(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
  today: TodayValue
): { travelDay: EntryTravelDay | null; daysUntil: number | null; days: number | null } {
  const startDate = startIso ? new Date(startIso) : null;
  const endDate = endIso ? new Date(endIso) : null;
  return {
    travelDay: entryTravelDay({ startDay: null, endDay: null, startDate, endDate }, today),
    daysUntil: daysUntilDay(dayOf(startDate), today.date),
    days: spanLength(dayOf(startDate), dayOf(endDate))?.days ?? null,
  };
}

/** One day of the widget's week. */
export interface DayRow {
  /** The instant this calendar day begins in the traveller's zone: a widget shows the row whose `fromUtc` <= now. */
  fromUtc: string;
  /** The entry's countdown as read ON that day (0 = starts that day); null once it has started or undated. */
  daysUntil: number | null;
  /** Day n of m of the entry's stored span on that day; null outside the span. */
  travelDay: { n: number; m: number } | null;
}

export const WIDGET_DAYS = 7;

/**
 * `days7`: today and the next six days in the traveller's zone, so a widget (which cannot run a
 * request at midnight) picks the row whose `fromUtc` is the latest one at or before now and
 * computes nothing. `startDay`/`endDay` are the entry's stored local days.
 */
export function widgetDays(
  today: TodayValue,
  startDay: string | null | undefined,
  endDay: string | null | undefined,
  /** A cruise's stops: its day n is then the stop's `dayNumber`, as on the cruise row. */
  stops?: readonly CruiseStopDay[]
): DayRow[] {
  return Array.from({ length: WIDGET_DAYS }, (_, i) => {
    const date = shiftDate(today.date, i);
    const asDay = (d: string) => new Date(`${d}T00:00:00Z`);
    // The row's own function, so "day N of this entry" has one answer.
    const day =
      startDay && endDay
        ? entryTravelDay(
            { startDay: asDay(startDay), endDay: asDay(endDay) },
            { date, zone: today.zone },
            stops
          )
        : null;
    return {
      fromUtc: new Date(startOfDayMs(date, today.zone)).toISOString(),
      daysUntil: daysUntilDay(startDay, date),
      travelDay: day ? { n: day.n, m: day.m } : null,
    };
  });
}
