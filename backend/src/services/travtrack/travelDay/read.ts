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
import { yieldToRequests } from "../../jobs/yieldToRequests";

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
  /**
   * What the envelope holds that is NOT the date: the stretch between two disjoint windows of a
   * date the clock repeated (a date-line crossing). The date's instants are the envelope minus
   * these holes — the union of its windows (ADR 0004 §5), never the envelope itself.
   */
  holes: InstantSpan[];
}

export type InstantSpan = { fromMs: number; untilMs: number };

export type ReadOptions = {
  /** What a `legacy` instant is cut in; day sources use the home zone, country days UTC. */
  legacyCut?: "home" | "utc";
};

export const dayRuleLabel = (windows: readonly DayWindow[]): DayRuleLabel => {
  const rules = new Set(windows.map((w) => w.rule));
  if (rules.size > 1) return "mixed";
  return rules.has("local") ? "local" : rules.has("legacy") ? "legacy" : "local";
};

/** Days read between two hand-backs of the event loop in a long `travelDaysOf`. */
export const READ_SLICE_DAYS = 60;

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
      holes: [],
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
    holes: gapsBetween(
      windows.map((w) => ({ fromMs: Date.parse(w.fromAt), untilMs: Date.parse(w.untilAt) }))
    ),
  };
}

/** The empty stretches between ascending intervals, after merging those that touch or overlap. */
export function gapsBetween(intervals: readonly InstantSpan[]): InstantSpan[] {
  const sorted = [...intervals].sort((a, b) => a.fromMs - b.fromMs);
  const gaps: InstantSpan[] = [];
  let reach = sorted.length > 0 ? sorted[0].untilMs : 0;
  for (const next of sorted.slice(1)) {
    if (next.fromMs > reach) gaps.push({ fromMs: reach, untilMs: next.fromMs });
    reach = Math.max(reach, next.untilMs);
  }
  return gaps;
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
    // A whole-history read (the re-cut's inferred rebuild) is thousands of days: hand the loop
    // back between slices so requests are served meanwhile. A short read never reaches a slice.
    if (out.length % READ_SLICE_DAYS === 0) await yieldToRequests();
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

const windowSpans = (reads: readonly TravelDayRead[]): InstantSpan[] =>
  reads.flatMap((r) =>
    r.windows.map((w) => ({ fromMs: Date.parse(w.fromAt), untilMs: Date.parse(w.untilAt) }))
  );

/**
 * The instants of the dates `[fromDate, toDate]` as an envelope `[fromMs, untilMs)` and the
 * `holes` inside it that belong to other dates: the UNION of the dates' windows (ADR 0004 §5).
 * Only the edges are read, so a year costs two bands, not 365: a hole needs a repeated date,
 * and an interior repeated date's hole is filled by a date of the range itself, so the middle
 * is taken as contiguous. An edge date the clock repeated (a westward date-line crossing on
 * New Year's night) leaves another date's instants between its two windows — those are holes.
 */
export async function spanOfDays(
  userId: string,
  fromDate: string,
  toDate: string,
  options: ReadOptions = {}
): Promise<{ fromMs: number; untilMs: number; fromZone: string; holes: InstantSpan[] }> {
  const headEnd = minDate(shiftDate(fromDate, EDGE_SCAN_DAYS), toDate);
  const tailStart = maxDate(shiftDate(toDate, -EDGE_SCAN_DAYS), fromDate);
  const overlap = tailStart <= shiftDate(headEnd, 1);
  const head = await travelDaysOf(userId, fromDate, overlap ? toDate : headEnd, options);
  const tail = overlap ? [] : await travelDaysOf(userId, tailStart, toDate, options);
  const spans = windowSpans([...head, ...tail]);
  if (!overlap) {
    // Between the scanned edges every date is in the range: bridge them without a hole.
    const h = head[head.length - 1];
    const t = tail[0];
    const from = h.windows.length > 0 ? Date.parse(h.windows[0].untilAt) : h.fromMs;
    const until =
      t.windows.length > 0 ? Date.parse(t.windows[t.windows.length - 1].fromAt) : t.fromMs;
    if (until > from) spans.push({ fromMs: from, untilMs: until });
  }
  const firstRead = head.find((r) => r.windows.length > 0) ?? head[0];
  if (spans.length === 0) {
    const lastRead = tail.length > 0 ? tail[tail.length - 1] : head[head.length - 1];
    return {
      fromMs: firstRead.fromMs,
      untilMs: Math.max(firstRead.fromMs, lastRead.untilMs),
      fromZone: firstRead.zone,
      holes: [],
    };
  }
  return {
    fromMs: Math.min(...spans.map((s) => s.fromMs)),
    untilMs: Math.max(...spans.map((s) => s.untilMs)),
    fromZone: firstRead.zone,
    holes: gapsBetween(spans),
  };
}

const minDate = (a: string, b: string) => (a < b ? a : b);
const maxDate = (a: string, b: string) => (a > b ? a : b);

/** The window a day's projections read: the envelope of the date's windows, minus its `holes`. */
export async function dayEnvelope(
  userId: string,
  date: string,
  options: ReadOptions = {}
): Promise<{ date: string; zone: string; fromMs: number; untilMs: number; holes: InstantSpan[] }> {
  const read = await travelDayOf(userId, date, options);
  return {
    date,
    zone: read.zone,
    fromMs: read.fromMs,
    untilMs: read.untilMs,
    holes: read.holes,
  };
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
