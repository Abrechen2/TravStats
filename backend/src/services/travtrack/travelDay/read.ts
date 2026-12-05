import {
  DAY_MS,
  dayWindows,
  shiftDate,
  startOfDayMs,
  zoneAt,
  type DayRule,
  type DayRules,
  type DayWindow,
  type Timeline,
  type ZoneChange,
  type ZoneSource,
} from "../../../shared/time/travelDay";
import { dayRulesOf, homeSpansFor, loadTimeline, sliceTimeline } from "./timeline";

/**
 * The travel-local day of an account, read from its evidence (ADR 0004). A day
 * is a policy applied to instants, never stored as truth: every answer here is
 * derived, and `travtrack_day_sources.windows` only caches it.
 */

/** Bump when the chain or its inputs change meaning: cached windows of an older version are dropped. */
export const DAY_RULE_VERSION = 1;

export type DayRuleLabel = DayRule | "mixed";

export interface TravelDayRead {
  date: string;
  /** The windows of the date, ascending; empty = the date was skipped. */
  windows: DayWindow[];
  zoneChanges: ZoneChange[];
  /** The zone at the first window's start (the home zone for a skipped date). */
  zone: string;
  zoneSource: ZoneSource;
  dayRule: DayRuleLabel;
  /** `[fromMs, untilMs)` first window start to last window end; empty for a skipped date. */
  fromMs: number;
  untilMs: number;
}

export type ReadOptions = {
  /** What a `legacy` instant is cut in; day sources use the home zone, country days UTC. */
  legacyCut?: "home" | "utc";
};

export const dayRuleLabel = (windows: readonly DayWindow[]): DayRuleLabel => {
  const rules = new Set(windows.map((w) => w.rule));
  if (rules.size > 1) return "mixed";
  return rules.has("local") ? "local" : rules.has("legacy") ? "legacy" : "local";
};

/** The band an answer for `date` reads (UTC+14 .. UTC-12 around the date). */
function bandOf(date: string): { fromMs: number; untilMs: number } {
  const start = Date.parse(`${date}T00:00:00.000Z`);
  return { fromMs: start - 14 * 3_600_000, untilMs: start + DAY_MS + 12 * 3_600_000 };
}

function readFrom(
  date: string,
  timeline: Timeline,
  rules: DayRules,
  options: ReadOptions
): TravelDayRead {
  const { windows, zoneChanges } = dayWindows(date, timeline, rules, options);
  if (windows.length === 0) {
    // Skipped: an empty interval where the date would have begun on the home clock.
    const homes = timeline.homeSpans ?? [];
    const home = homes.length > 0 ? homes[homes.length - 1].zone : "UTC";
    const at = startOfDayMs(date, home);
    return {
      date,
      windows,
      zoneChanges,
      zone: home,
      zoneSource: "home",
      dayRule: "local",
      fromMs: at,
      untilMs: at,
    };
  }
  const first = windows[0];
  const answer = zoneAt(timeline, first.fromAt);
  return {
    date,
    windows,
    zoneChanges,
    zone: first.zone,
    zoneSource: first.rule === "legacy" ? "home" : answer.source,
    dayRule: dayRuleLabel(windows),
    fromMs: Date.parse(first.fromAt),
    untilMs: Date.parse(windows[windows.length - 1].untilAt),
  };
}

/** The windows of one date. */
export async function travelDayOf(
  userId: string,
  date: string,
  options: ReadOptions = {}
): Promise<TravelDayRead> {
  const rules = await dayRulesOf(userId);
  const band = bandOf(date);
  const timeline = await loadTimeline(userId, band.fromMs, band.untilMs, rules);
  return readFrom(date, timeline, rules, options);
}

/** The windows of several consecutive dates over one evidence read. */
export async function travelDaysOf(
  userId: string,
  fromDate: string,
  toDate: string,
  options: ReadOptions = {}
): Promise<TravelDayRead[]> {
  const rules = await dayRulesOf(userId);
  const first = bandOf(fromDate);
  const last = bandOf(toDate);
  const timeline = await loadTimeline(userId, first.fromMs, last.untilMs, rules);
  const out: TravelDayRead[] = [];
  for (let d = fromDate; d <= toDate; d = shiftDate(d, 1)) {
    const band = bandOf(d);
    out.push(readFrom(d, sliceTimeline(timeline, band.fromMs, band.untilMs), rules, options));
  }
  return out;
}

/** The dates whose windows intersect the UTC day `utcDay`, ascending (`profileDaysOfUtcDay`'s successor). */
export async function ruleDaysOfUtcDay(
  userId: string,
  utcDay: string,
  options: ReadOptions = {}
): Promise<string[]> {
  const from = Date.parse(`${utcDay}T00:00:00.000Z`);
  const until = from + DAY_MS;
  const reads = await travelDaysOf(userId, shiftDate(utcDay, -1), shiftDate(utcDay, 1), options);
  return reads
    .filter((r) =>
      r.windows.some((w) => Date.parse(w.fromAt) < until && Date.parse(w.untilAt) > from)
    )
    .map((r) => r.date);
}

/** Dates scanned from each edge of a range for the first and last window (a skipped date has none). */
const EDGE_SCAN_DAYS = 3;

/**
 * `[fromMs, untilMs)` of the dates `[fromDate, toDate]`: the first window of the
 * first date that has one to the last window of the last. Only the two edges are
 * read, so a year costs two bands, not 365. It equals the union of the dates'
 * windows except where a repeated edge date leaves another date's instants between
 * its two windows (a westward date-line crossing on New Year's night).
 */
export async function spanOfDays(
  userId: string,
  fromDate: string,
  toDate: string,
  options: ReadOptions = {}
): Promise<{ fromMs: number; untilMs: number; fromZone: string }> {
  const head = await travelDaysOf(
    userId,
    fromDate,
    minDate(shiftDate(fromDate, EDGE_SCAN_DAYS), toDate),
    options
  );
  const tail = await travelDaysOf(
    userId,
    maxDate(shiftDate(toDate, -EDGE_SCAN_DAYS), fromDate),
    toDate,
    options
  );
  const first = head.find((r) => r.windows.length > 0) ?? head[0];
  const last = [...tail].reverse().find((r) => r.windows.length > 0) ?? tail[tail.length - 1];
  return {
    fromMs: first.fromMs,
    untilMs: Math.max(first.fromMs, last.untilMs),
    fromZone: first.zone,
  };
}

const minDate = (a: string, b: string) => (a < b ? a : b);
const maxDate = (a: string, b: string) => (a > b ? a : b);

/** The window a day's projections read: the envelope of the date's windows. */
export async function dayEnvelope(
  userId: string,
  date: string,
  options: ReadOptions = {}
): Promise<{ date: string; zone: string; fromMs: number; untilMs: number }> {
  const read = await travelDayOf(userId, date, options);
  return { date, zone: read.zone, fromMs: read.fromMs, untilMs: read.untilMs };
}

export { homeSpansFor };

/** The dates a span `[fromMs, untilMs)` touches, with their envelopes, ascending. */
export async function daysTouching(
  userId: string,
  span: { fromMs: number; untilMs: number }
): Promise<Array<{ day: string; zone: string; fromMs: number; untilMs: number }>> {
  const first = new Date(span.fromMs).toISOString().slice(0, 10);
  const last = new Date(Math.max(span.fromMs, span.untilMs - 1)).toISOString().slice(0, 10);
  const reads = await travelDaysOf(userId, shiftDate(first, -1), shiftDate(last, 1));
  return reads
    .filter((r) =>
      r.windows.some(
        (w) =>
          Date.parse(w.fromAt) < Math.max(span.untilMs, span.fromMs + 1) &&
          Date.parse(w.untilAt) > span.fromMs
      )
    )
    .map((r) => ({ day: r.date, zone: r.zone, fromMs: r.fromMs, untilMs: r.untilMs }));
}

/**
 * Maps an instant to the date it belongs to over `[fromDate, toDate]` (ADR 0004): travel-local
 * from the cutover, UTC before it (`legacyCut: "utc"`, the rule of month values and country
 * days), and UTC for an instant no window of the range covers.
 */
export async function dateOfInstantFn(
  userId: string,
  fromDate: string,
  toDate: string
): Promise<(ms: number) => string> {
  const reads = await travelDaysOf(userId, shiftDate(fromDate, -1), shiftDate(toDate, 1), {
    legacyCut: "utc",
  });
  const cells = reads
    .flatMap((r) =>
      r.windows.map((w) => ({
        from: Date.parse(w.fromAt),
        until: Date.parse(w.untilAt),
        date: r.date,
      }))
    )
    .sort((a, b) => a.from - b.from);
  return (ms) => {
    let lo = 0;
    let hi = cells.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cells[mid].until <= ms) lo = mid + 1;
      else if (cells[mid].from > ms) hi = mid - 1;
      else return cells[mid].date;
    }
    return new Date(ms).toISOString().slice(0, 10);
  };
}
