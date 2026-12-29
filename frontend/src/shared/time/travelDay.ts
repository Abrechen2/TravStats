/**
 * The travel-local day (ADR 0004): which calendar day a person is in, from
 * where they are — pure functions over explicit inputs, no database, no host
 * zone, no clock. MIRRORED byte for byte at frontend/src/shared/time/travelDay.ts
 * (a backend test pins the two files against each other) and run against the
 * shared vectors (`shared/time/vectors.json`, version 3) by every tree.
 *
 * The chain answers "which zone is the person in at instant T":
 * device → flight → land → entry → ship → carried → nautical → home.
 * Every answer depends only on evidence in [T − 7 d, T], so it never depends
 * on where a query happened to start reading.
 *
 * Caps are half-open: evidence "within 6 h" means age < 6 h, so a window
 * boundary is an exact instant and no window overlaps its neighbour.
 */

export type ZoneSource =
  "device" | "flight" | "land" | "entry" | "ship" | "carried" | "nautical" | "home";

/** One fix. `zone` is what the device said; `geoZone` is `zoneOf(lat, lon)` computed by the caller. */
export interface TimelinePoint {
  t: string;
  zone?: string | null;
  geoZone?: string | null;
}

export interface TimelineFlight {
  semantics?: "REAL" | "LEGACY_FAKE_UTC" | "DATE_ONLY" | "UNKNOWN";
  depAt?: string | null;
  arrAt?: string | null;
  depZone?: string | null;
  arrZone?: string | null;
  /** Civil flight date, for DATE_ONLY. */
  date?: string | null;
}

export interface TimelineEntry {
  kind: "cruiseStop" | "seaDay" | "lodging" | "trip";
  /** Null = the entry only covers time (a trip without a zone, a sea day). */
  zone?: string | null;
  /** Instants, or civil dates read in the entry's zone (UTC when it has none). */
  fromAt?: string | null;
  untilAt?: string | null;
  fromDate?: string | null;
  lastDate?: string | null;
}

export interface HomeSpan {
  /** Null = since ever. */
  fromAt: string | null;
  zone: string;
}

export interface Timeline {
  points?: TimelinePoint[];
  flights?: TimelineFlight[];
  entries?: TimelineEntry[];
  homeSpans?: HomeSpan[];
}

export interface DayRules {
  /** The account's cutover instant; absent = no legacy part. */
  cutoverAt?: string | null;
  recuts?: { fromAt: string; untilAt: string }[];
}

export type DayRule = "legacy" | "local";

export interface ZoneAnswer {
  zone: string;
  source: ZoneSource;
  /** `default-utc` when nothing at all named a zone. */
  hint?: "default-utc";
}

export interface DayWindow {
  fromAt: string;
  untilAt: string;
  zone: string;
  rule: DayRule;
}

export interface ZoneChange {
  at: string;
  from: string;
  to: string;
}

export interface DayWindows {
  windows: DayWindow[];
  zoneChanges: ZoneChange[];
}

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
const DEVICE_CAP_MS = 6 * HOUR_MS;
const HOLD_CAP_MS = 6 * HOUR_MS;
const LOOKBACK_MS = 7 * DAY_MS;
const LAND_SWITCH_MS = 30 * 60_000;
/** UTC+14 .. UTC−12: the span of offsets any instant of a date can have. */
const EARLIEST_OFFSET_MS = 14 * HOUR_MS;
const LATEST_OFFSET_MS = 12 * HOUR_MS;

// ---------------------------------------------------------------------------
// Zone primitives (Intl only; never the host zone)
// ---------------------------------------------------------------------------

/** Far more than the ~600 real zones; a bound, not a tuning knob. */
const MAX_CACHED_ZONES = 1024;

const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatterFor(zone: string): Intl.DateTimeFormat | null {
  const cached = formatters.get(zone);
  if (cached !== undefined) return cached;
  let made: Intl.DateTimeFormat | null;
  try {
    made = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    made = null; // a zone this runtime does not know is an answer, not a failure
  }
  // Only hits are cached: a miss keyed by a client-supplied name would grow the map
  // without bound, and even hits (case variants) are capped.
  if (made !== null) {
    if (formatters.size >= MAX_CACHED_ZONES) formatters.clear();
    formatters.set(zone, made);
  }
  return made;
}

const IANA_NAME = /^(UTC|[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)+)$/;

/** A zone name this runtime knows; a raw offset is not a place. */
export function isKnownZone(zone: unknown): zone is string {
  return typeof zone === "string" && IANA_NAME.test(zone) && formatterFor(zone) !== null;
}

/** Offset in ms (east positive) the zone has at an instant, second resolution. */
export function zoneOffsetMs(ms: number, zone: string): number {
  const f = formatterFor(zone);
  if (f === null) throw new Error(`Unknown zone: ${zone}`);
  const whole = Math.floor(ms / 1000) * 1000;
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(whole))) {
    if (part.type !== "literal") p[part.type] = Number(part.value);
  }
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - whole;
}

/** `YYYY-MM-DD` an instant shows in a zone. */
export function localDateOf(ms: number, zone: string): string {
  return new Date(ms + zoneOffsetMs(ms, zone)).toISOString().slice(0, 10);
}

function isoDate(date: string): number {
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(ms)) throw new Error(`Invalid date: ${date}`);
  return ms;
}

export function shiftDate(date: string, days: number): string {
  return new Date(isoDate(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetweenDates(a: string, b: string): number {
  return Math.round((isoDate(b) - isoDate(a)) / DAY_MS);
}

/**
 * Answers of `startOfDayMs`, bounded. The search costs about 80 zone lookups and a long read asks
 * the same (date, zone) pairs again for every band that touches them: unmemoised, it was three
 * quarters of a whole-history re-cut (2.9.0-rc.2, 2026-12-06).
 */
const START_OF_DAY_CACHE_MAX = 50_000;
const startOfDayCache = new Map<string, number>();

/** The first instant a calendar date exists in a zone (a zone that skips 00:00 begins later). */
export function startOfDayMs(date: string, zone: string): number {
  const key = `${date}|${zone}`;
  const hit = startOfDayCache.get(key);
  if (hit !== undefined) return hit;
  const v = searchStartOfDayMs(date, zone);
  if (startOfDayCache.size >= START_OF_DAY_CACHE_MAX) startOfDayCache.clear();
  startOfDayCache.set(key, v);
  return v;
}

function searchStartOfDayMs(date: string, zone: string): number {
  const mid = isoDate(date);
  const step = 15 * 60_000;
  let t = mid - EARLIEST_OFFSET_MS - HOUR_MS;
  const end = mid + DAY_MS + LATEST_OFFSET_MS;
  let before = t;
  for (; t <= end; t += step) {
    if (localDateOf(t, zone) >= date) {
      if (t === before) return t;
      let lo = before; // date < D here
      let hi = t; // date >= D here
      while (hi - lo > 1) {
        const m = lo + Math.floor((hi - lo) / 2);
        if (localDateOf(m, zone) >= date) hi = m;
        else lo = m;
      }
      return hi;
    }
    before = t;
  }
  throw new Error(`No start of day for ${date} in ${zone}`);
}

/** A wall clock (ms as if UTC) to the instant it names in a zone; a gap reads on the earlier clock, a fold takes the first. */
export function wallToInstantMs(wallMs: number, zone: string): number {
  const before = zoneOffsetMs(wallMs - DAY_MS, zone);
  const after = zoneOffsetMs(wallMs + DAY_MS, zone);
  const valid = [before, after]
    .map((off) => wallMs - off)
    .filter((t, i, all) => all.indexOf(t) === i)
    .filter((t) => t + zoneOffsetMs(t, zone) === wallMs)
    .sort((a, b) => a - b);
  return valid.length > 0 ? valid[0] : wallMs - before;
}

// ---------------------------------------------------------------------------
// Normalised inputs
// ---------------------------------------------------------------------------

interface Pt {
  t: number;
  zone: string | null;
  geo: string | null;
}

interface Span {
  kind: TimelineEntry["kind"];
  zone: string | null;
  from: number;
  until: number;
  lastDate: string | null;
}

interface Prepared {
  points: Pt[];
  flights: { dep: number; arr: number; depZone: string; arrZone: string | null }[];
  spans: Span[];
  homes: { from: number; zone: string }[];
}

function ms(iso: string): number {
  const v = Date.parse(iso);
  if (!Number.isFinite(v)) throw new Error(`Invalid instant: ${iso}`);
  return v;
}

const known = (z: string | null | undefined): string | null => (isKnownZone(z) ? z : null);

function spanOf(e: TimelineEntry, fallbackZone: string | null): Span | null {
  const zone = known(e.zone);
  const readZone = zone ?? fallbackZone ?? "UTC";
  const from = e.fromAt ? ms(e.fromAt) : e.fromDate ? startOfDayMs(e.fromDate, readZone) : null;
  let until: number | null = null;
  let lastDate = e.lastDate ?? null;
  if (e.untilAt) until = ms(e.untilAt);
  else if (e.lastDate) until = startOfDayMs(shiftDate(e.lastDate, 1), readZone);
  if (from === null || until === null || until <= from) return null;
  lastDate ??= localDateOf(until - 1, readZone);
  return { kind: e.kind, zone, from, until, lastDate };
}

/** Everything the chain reads, parsed once. `lo`/`hi` bound the evidence to [T − 7 d, T] when given. */
function prepare(tl: Timeline, lo: number, hi: number): Prepared {
  const points: Pt[] = [];
  for (const p of tl.points ?? []) {
    const t = ms(p.t);
    if (t <= lo || t > hi) continue;
    points.push({ t, zone: known(p.zone), geo: known(p.geoZone) });
  }
  points.sort((a, b) => a.t - b.t);

  const flights: Prepared["flights"] = [];
  const spans: Span[] = [];
  for (const f of tl.flights ?? []) {
    const depZone = known(f.depZone);
    const arrZone = known(f.arrZone);
    if (f.semantics === "DATE_ONLY") {
      if (arrZone && f.date) {
        spans.push({
          kind: "trip",
          zone: arrZone,
          from: startOfDayMs(shiftDate(f.date, 1), arrZone),
          until: startOfDayMs(shiftDate(f.date, 2), arrZone),
          lastDate: shiftDate(f.date, 1),
        });
      }
      continue;
    }
    if (f.semantics === "UNKNOWN" || !f.depAt || !f.arrAt || !depZone) continue;
    let dep = ms(f.depAt);
    let arr = ms(f.arrAt);
    if (f.semantics === "LEGACY_FAKE_UTC") {
      if (!arrZone) continue;
      dep = wallToInstantMs(dep, depZone);
      arr = wallToInstantMs(arr, arrZone);
    }
    if (arr > dep) flights.push({ dep, arr, depZone, arrZone });
  }

  const entries: TimelineEntry[] = tl.entries ?? [];
  const ports = entries
    .filter((e) => e.kind === "cruiseStop" && known(e.zone))
    .map((e) => spanOf(e, null))
    .filter((s): s is Span => s !== null);
  for (const e of entries) {
    let fallback: string | null = null;
    if (e.kind === "seaDay" && e.fromDate) {
      // A sea day keeps the previous port's clock (ships keep port time).
      const prev = ports
        .filter((s) => s.lastDate !== null && s.lastDate < (e.fromDate as string))
        .sort((a, b) => b.from - a.from)[0];
      fallback = prev?.zone ?? null;
      const s = spanOf({ ...e, zone: null }, fallback);
      if (s) spans.push({ ...s, zone: fallback });
      continue;
    }
    const s = spanOf(e, fallback);
    if (s && s.until > lo && s.from <= hi) spans.push(s);
  }

  const homes = (tl.homeSpans ?? [])
    .map((h) => ({ from: h.fromAt === null ? -Infinity : ms(h.fromAt), zone: h.zone }))
    .filter((h) => known(h.zone) !== null)
    .sort((a, b) => a.from - b.from);
  return { points, flights, spans, homes };
}

// ---------------------------------------------------------------------------
// zoneAt
// ---------------------------------------------------------------------------

const NAUTICAL = /^Etc\/GMT[+-]\d+$/;

function homeZoneAtMs(homes: Prepared["homes"], t: number): string | null {
  let zone: string | null = null;
  for (const h of homes) if (h.from <= t) zone = h.zone;
  return zone;
}

interface Evidence {
  t: number;
  zone: string;
}

function resolve(p: Prepared, t: number): ZoneAnswer {
  // 1 device
  let device: Pt | null = null;
  for (const pt of p.points) if (pt.zone && pt.t <= t) device = pt;
  if (device && t - device.t < DEVICE_CAP_MS) {
    return { zone: device.zone as string, source: "device" };
  }

  // 2 flight: one in the air wins; else the latest landing still inside its hold
  const airborne = p.flights.find((f) => f.dep <= t && t < f.arr);
  if (airborne) return { zone: airborne.depZone, source: "flight" };
  const landed = p.flights
    .filter((f) => f.arrZone && f.arr <= t && t < f.arr + HOLD_CAP_MS)
    .sort((a, b) => b.arr - a.arr)[0];
  if (landed) return { zone: landed.arrZone as string, source: "flight" };

  // 3 land: a switch needs two points >= 30 min apart in the new zone
  let landZone: string | null = null;
  let landLast = 0;
  let cand: { zone: string; t: number } | null = null;
  for (const pt of p.points) {
    if (pt.zone || !pt.geo || NAUTICAL.test(pt.geo) || pt.t > t) continue;
    if (landZone === null || pt.geo === landZone) {
      landZone = pt.geo;
      landLast = pt.t;
      cand = null;
    } else if (cand && cand.zone === pt.geo) {
      if (pt.t - cand.t >= LAND_SWITCH_MS) {
        landZone = pt.geo;
        landLast = pt.t;
        cand = null;
      }
    } else {
      cand = { zone: pt.geo, t: pt.t };
    }
  }
  if (landZone && t - landLast < HOLD_CAP_MS) return { zone: landZone, source: "land" };

  // 4 entry: the latest-starting covering entry wins
  const covering = p.spans.filter((s) => s.from <= t && t < s.until);
  const withZone = covering
    .filter((s) => s.zone && s.kind !== "seaDay")
    .sort((a, b) => b.from - a.from)[0];
  if (withZone) return { zone: withZone.zone as string, source: "entry" };

  // 5 ship
  const sea = covering
    .filter((s) => s.kind === "seaDay" && s.zone)
    .sort((a, b) => b.from - a.from)[0];
  if (sea) return { zone: sea.zone as string, source: "ship" };

  // 6 carried: the last evidence of 1-5, inside the entry that covers now, at most 7 days old
  if (covering.length > 0) {
    const evidence: Evidence[] = [];
    if (device) evidence.push({ t: device.t, zone: device.zone as string });
    if (landZone) evidence.push({ t: landLast, zone: landZone });
    for (const f of p.flights)
      if (f.arrZone && f.arr <= t) evidence.push({ t: f.arr, zone: f.arrZone });
    for (const s of p.spans) {
      if (s.zone && s.kind !== "seaDay" && s.from <= t) {
        evidence.push({ t: Math.min(t, s.until), zone: s.zone });
      }
    }
    const coverStart = Math.min(...covering.map((s) => s.from));
    const best = evidence
      .filter((e) => e.t >= coverStart && t - e.t < LOOKBACK_MS)
      .sort((a, b) => b.t - a.t)[0];
    if (best) return { zone: best.zone, source: "carried" };
  }

  // 7 nautical
  let sea7: Pt | null = null;
  for (const pt of p.points)
    if (!pt.zone && pt.geo && NAUTICAL.test(pt.geo) && pt.t <= t) sea7 = pt;
  if (sea7 && t - sea7.t < HOLD_CAP_MS) return { zone: sea7.geo as string, source: "nautical" };

  // 8 home
  const home = homeZoneAtMs(p.homes, t);
  if (home) return { zone: home, source: "home" };
  return { zone: "UTC", source: "home", hint: "default-utc" };
}

/** Which zone the person is in at an instant. Reads only evidence in [instant − 7 d, instant]. */
export function zoneAt(timeline: Timeline, instant: string | number | Date): ZoneAnswer {
  const t = typeof instant === "string" ? ms(instant) : new Date(instant).getTime();
  return resolve(prepare(timeline, t - LOOKBACK_MS, t), t);
}

/** The calendar day the wall shows where the person is. */
export function travelDay(timeline: Timeline, instant: string | number | Date): string {
  const t = typeof instant === "string" ? ms(instant) : new Date(instant).getTime();
  return localDateOf(t, zoneAt(timeline, t).zone);
}

// ---------------------------------------------------------------------------
// ruleAt
// ---------------------------------------------------------------------------

/** Which cut applies at an instant: a re-cut span, else legacy before the cutover, else local. */
export function ruleAt(rules: DayRules, instant: string | number | Date): DayRule {
  const t = typeof instant === "string" ? ms(instant) : new Date(instant).getTime();
  for (const r of rules.recuts ?? []) if (ms(r.fromAt) <= t && t < ms(r.untilAt)) return "local";
  if (rules.cutoverAt && t < ms(rules.cutoverAt)) return "legacy";
  return "local";
}

// ---------------------------------------------------------------------------
// dayWindows
// ---------------------------------------------------------------------------

export interface DayWindowOptions {
  /** What a `legacy` instant is cut in: the home zone in force (day sources) or UTC (country days). */
  legacyCut?: "home" | "utc";
}

/** Times at which the chain's answer can change; a superset is fine. */
function breakpoints(
  p: Prepared,
  tl: Timeline,
  rules: DayRules,
  from: number,
  to: number
): number[] {
  const base: number[] = [];
  for (const pt of p.points) base.push(pt.t);
  for (const f of p.flights) base.push(f.dep, f.arr);
  for (const s of p.spans) base.push(s.from, s.until);
  const out = new Set<number>();
  for (const b of base) for (const off of [0, HOLD_CAP_MS, LOOKBACK_MS]) out.add(b + off);
  for (const h of tl.homeSpans ?? []) if (h.fromAt) out.add(ms(h.fromAt));
  if (rules.cutoverAt) out.add(ms(rules.cutoverAt));
  for (const r of rules.recuts ?? []) out.add(ms(r.fromAt)).add(ms(r.untilAt));
  return [...out].filter((x) => x > from && x < to);
}

interface Cut {
  rule: DayRule;
  zone: string;
}

/** Every distinct local-midnight and offset transition of a zone inside (from, to). */
function zoneBreaks(zone: string, from: number, to: number): number[] {
  const out: number[] = [];
  const step = 15 * 60_000;
  let prev = from;
  let prevOff = zoneOffsetMs(from, zone);
  for (let t = from + step; t < to + step; t += step) {
    const at = Math.min(t, to);
    const off = zoneOffsetMs(at, zone);
    if (off !== prevOff) {
      let lo = prev;
      let hi = at;
      while (hi - lo > 1) {
        const m = lo + Math.floor((hi - lo) / 2);
        if (zoneOffsetMs(m, zone) === prevOff) lo = m;
        else hi = m;
      }
      out.push(hi);
    }
    prev = at;
    prevOff = off;
    if (at === to) break;
  }
  // local midnights inside each constant-offset stretch
  const edges = [from, ...out, to];
  for (let i = 0; i < edges.length - 1; i++) {
    const off = zoneOffsetMs(edges[i], zone);
    let k = Math.floor((edges[i] + off) / DAY_MS) + 1;
    for (; k * DAY_MS - off < edges[i + 1]; k++) out.push(k * DAY_MS - off);
  }
  return out.filter((x) => x > from && x < to);
}

/**
 * The maximal half-open intervals whose instants map to `date`, with the rule
 * and zone each was cut by. A date may have several windows (a clock that went
 * back, a rule seam) or none (a date skipped across the date line).
 */
export function dayWindows(
  date: string,
  timeline: Timeline,
  rules: DayRules = {},
  options: DayWindowOptions = {}
): DayWindows {
  const dayStart = isoDate(date);
  const bandFrom = dayStart - EARLIEST_OFFSET_MS;
  const bandTo = dayStart + DAY_MS + LATEST_OFFSET_MS;
  const prepared = prepare(timeline, bandFrom - LOOKBACK_MS, bandTo);
  const homes = prepared.homes;
  const legacyCut = options.legacyCut ?? "home";

  const cutAt = (t: number): Cut => {
    const rule = ruleAt(rules, t);
    if (rule === "local") return { rule, zone: resolveBounded(prepared, t).zone };
    if (legacyCut === "utc") return { rule, zone: "UTC" };
    return { rule, zone: homeZoneAtMs(homes, t) ?? "UTC" };
  };

  const marks = [
    bandFrom,
    ...breakpoints(prepared, timeline, rules, bandFrom, bandTo).sort((a, b) => a - b),
    bandTo,
  ];
  const uniq = marks.filter((x, i) => i === 0 || x !== marks[i - 1]);

  type Piece = { from: number; until: number; date: string; rule: DayRule; zone: string };
  const pieces: Piece[] = [];
  const changes: ZoneChange[] = [];
  let lastZone: string | null = null;
  for (let i = 0; i < uniq.length - 1; i++) {
    const segFrom = uniq[i];
    const segTo = uniq[i + 1];
    const cut = cutAt(segFrom);
    if (lastZone !== null && lastZone !== cut.zone) {
      changes.push({ at: new Date(segFrom).toISOString(), from: lastZone, to: cut.zone });
    }
    lastZone = cut.zone;
    const inner = [segFrom, ...zoneBreaks(cut.zone, segFrom, segTo).sort((a, b) => a - b), segTo];
    for (let j = 0; j < inner.length - 1; j++) {
      if (inner[j] === inner[j + 1]) continue;
      pieces.push({
        from: inner[j],
        until: inner[j + 1],
        date: localDateOf(inner[j], cut.zone),
        rule: cut.rule,
        zone: cut.zone,
      });
    }
  }

  const windows: DayWindow[] = [];
  for (const piece of pieces) {
    if (piece.date !== date) continue;
    const last = windows[windows.length - 1];
    if (last && Date.parse(last.untilAt) === piece.from && last.rule === piece.rule) {
      last.untilAt = new Date(piece.until).toISOString();
    } else {
      windows.push({
        fromAt: new Date(piece.from).toISOString(),
        untilAt: new Date(piece.until).toISOString(),
        zone: piece.zone,
        rule: piece.rule,
      });
    }
  }
  const inside = (at: string): boolean => windows.some((w) => w.fromAt <= at && at < w.untilAt);
  return { windows, zoneChanges: changes.filter((c) => inside(c.at)) };
}

/** `resolve` over already-prepared evidence, narrowed to the instant's own lookback. */
function resolveBounded(p: Prepared, t: number): ZoneAnswer {
  const lo = t - LOOKBACK_MS;
  const narrowed: Prepared = {
    ...p,
    points: p.points.filter((x) => x.t > lo && x.t <= t),
  };
  return resolve(narrowed, t);
}

// ---------------------------------------------------------------------------
// tripDay
// ---------------------------------------------------------------------------

export interface CruiseStopDay {
  date: string;
  stopDate?: string | null;
  dayNumber: number;
  isAtSea?: boolean;
}

export interface TripDayInput {
  startDate: string;
  endDate: string;
  todays: string[];
  stops?: CruiseStopDay[];
}

/** M = calendar days of the stored span; N = days(start → today) + 1, clamped to 1..M. */
export function tripDay(input: { startDate: string; endDate: string; today: string }): {
  n: number;
  m: number;
} {
  const m = Math.max(1, daysBetweenDates(input.startDate, input.endDate) + 1);
  const n = daysBetweenDates(input.startDate, input.today) + 1;
  return { n: Math.min(m, Math.max(1, n)), m };
}

/**
 * A cruise's day: the `dayNumber` of the stop whose `stopDate` (a sea day: its
 * legacy `date`) is today. Stops of one date share a number; a date that
 * repeats maps its k-th occurrence to the k-th distinct number of that date.
 */
export function cruiseDay(stops: CruiseStopDay[], today: string, occurrence = 0): number | null {
  const numbers = [
    ...new Set(
      stops
        .filter((s) => (s.isAtSea ? s.date : (s.stopDate ?? s.date)) === today)
        .map((s) => s.dayNumber)
    ),
  ].sort((a, b) => a - b);
  if (numbers.length === 0) return null;
  return numbers[Math.min(occurrence, numbers.length - 1)];
}

/**
 * The zone changes worth a notice: only those where the clock really jumps at that instant.
 * `dayWindows` cuts on zone NAMES (Berlin -> Vienna is a change), but a person reads the
 * wall clock, so a notice for a change that moves it by nothing is noise (forgejo#468). Decided
 * per instant, not per zone pair: Berlin and Tunis agree in winter and differ by an hour in
 * summer. `zoneChanges` itself stays whole — `zoneAtOf` and the current-day lookup read it.
 */
export function visibleZoneChanges(changes: readonly ZoneChange[]): ZoneChange[] {
  return changes.filter((c) => {
    const at = Date.parse(c.at);
    if (!Number.isFinite(at)) return false;
    return zoneOffsetMs(at, c.from) !== zoneOffsetMs(at, c.to);
  });
}

// ---------------------------------------------------------------------------
// Vector glue — one evaluator for the five ops, shared by every runner
// ---------------------------------------------------------------------------

export const TRAVEL_VECTOR_OPS = [
  "zoneAt",
  "travelDay",
  "dayWindows",
  "tripDay",
  "ruleAt",
  "zoneChangeNotices",
] as const;

interface VectorTimelineInput {
  timeline?: Timeline;
  rules?: DayRules;
  instant?: string;
  date?: string;
  legacyCut?: "home" | "utc";
  changes?: ZoneChange[];
}

/** Evaluates one travel vector; the result has exactly the keys the case's `expect` names. */
export function evaluateTravelVector(op: string, input: unknown): Record<string, unknown> {
  const i = input as VectorTimelineInput & Partial<TripDayInput>;
  switch (op) {
    case "zoneAt": {
      const a = zoneAt(i.timeline ?? {}, i.instant as string);
      return { zone: a.zone, source: a.source };
    }
    case "travelDay":
      return { day: travelDay(i.timeline ?? {}, i.instant as string) };
    case "dayWindows": {
      const w = dayWindows(i.date as string, i.timeline ?? {}, i.rules ?? {}, {
        legacyCut: i.legacyCut,
      });
      return { windows: w.windows, zoneChanges: w.zoneChanges };
    }
    case "tripDay": {
      const todays = i.todays ?? [];
      if (i.stops) return { ns: todays.map((d) => cruiseDay(i.stops as CruiseStopDay[], d)) };
      const ns = todays.map(
        (d) =>
          tripDay({ startDate: i.startDate as string, endDate: i.endDate as string, today: d }).n
      );
      return {
        m: tripDay({
          startDate: i.startDate as string,
          endDate: i.endDate as string,
          today: i.startDate as string,
        }).m,
        ns,
      };
    }
    case "ruleAt":
      return { rule: ruleAt(i.rules ?? {}, i.instant as string) };
    case "zoneChangeNotices":
      return { notices: visibleZoneChanges(i.changes ?? []) };
    default:
      throw new Error(`Unknown travel vector op: ${op}`);
  }
}
