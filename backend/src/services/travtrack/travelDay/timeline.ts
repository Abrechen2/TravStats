import { prisma } from "../../../db";
import logger from "../../../utils/logger";
import { zoneOf } from "../../../shared/time/zoneOf";
import {
  DAY_MS,
  HOUR_MS,
  type DayRules,
  type HomeSpan,
  type Timeline,
  type TimelineEntry,
  type TimelineFlight,
  type TimelinePoint,
} from "../../../shared/time/travelDay";
import { profileZoneOf } from "../../../shared/time/profileZone";
import { homeSpansOf } from "../../settings/homeZoneSpans";

/**
 * Loads the evidence the pure zone chain (`shared/time/travelDay.ts`, ADR 0004)
 * reads, bounded to a band of instants. The chain looks back at most seven days
 * from any instant, so a band that starts seven days before the first instant
 * asked about answers the same as reading the whole history.
 *
 * Points are thinned to what the chain can see: the first and last zoned fix of
 * every hour-long run of one zone (the device answer holds for six hours, so
 * an hourly heartbeat keeps it exact) and one zone-less fix per quarter hour,
 * given its zone by the geo lookup. Nothing here holds a position afterwards.
 *
 * Known imprecision, accepted: the quarter-hour sampling of zone-less fixes moves the evidence
 * they give (a land switch, a zone change by position) by up to 15 minutes, so a window edge
 * derived from them can sit up to 15 minutes off the true instant. Zoned fixes are exact.
 */

/** A band's lookback: the longest cap of the chain (`carried`). */
export const LOOKBACK_MS = 7 * DAY_MS;
/** One zone-less fix per quarter hour (900 s in the query); the land switch needs two 30 minutes apart. */
/** Cached zone lookups per rounded coordinate (0.01 degree), bounded. */
const GEO_CACHE_MAX = 20_000;
const geoCache = new Map<string, string | null>();

function geoZoneOf(lat: number, lon: number): string | null {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = geoCache.get(key);
  if (hit !== undefined) return hit;
  let zone: string | null;
  try {
    zone = zoneOf({ lat, lon });
  } catch (error) {
    // A lookup that cannot run is not "no zone": say so, once per coordinate cell.
    logger.warn({
      operation: "travel_day_geo_zone",
      message: "Zone lookup failed for a point; the chain goes on without it",
      context: { error: error instanceof Error ? error.message : String(error) },
    });
    zone = null;
  }
  if (geoCache.size >= GEO_CACHE_MAX) geoCache.clear();
  geoCache.set(key, zone);
  return zone;
}

async function pointsIn(userId: string, from: Date, to: Date): Promise<TimelinePoint[]> {
  const [zoned, bare] = await Promise.all([
    prisma.$queryRaw<{ t: Date; zone: string }[]>`
      SELECT t, zone FROM (
        SELECT t, zone,
               lag(zone) OVER w AS pz, lead(zone) OVER w AS nz,
               date_trunc('hour', t) AS h,
               lag(date_trunc('hour', t)) OVER w AS ph,
               lead(date_trunc('hour', t)) OVER w AS nh
          FROM travtrack_points
         WHERE user_id = ${userId} AND zone IS NOT NULL AND t >= ${from} AND t < ${to}
        WINDOW w AS (ORDER BY t, seq)) x
       WHERE pz IS DISTINCT FROM zone OR nz IS DISTINCT FROM zone
          OR ph IS DISTINCT FROM h OR nh IS DISTINCT FROM h
       ORDER BY t`,
    // One fix per 900 s bucket (900 s); the bucket is a column so DISTINCT ON and ORDER BY agree.
    prisma.$queryRaw<{ t: Date; lat: number; lon: number }[]>`
      SELECT t, lat, lon FROM (
        SELECT DISTINCT ON (b) b, t, lat, lon FROM (
          SELECT floor(extract(epoch FROM t) / 900) AS b, t, lat, lon
            FROM travtrack_points
           WHERE user_id = ${userId} AND zone IS NULL AND t >= ${from} AND t < ${to}) q
         ORDER BY b, t) z
       ORDER BY t`,
  ]);
  // Sorted once (ISO strings of one length sort as instants): `sliceTimeline` bisects them.
  return [
    ...zoned.map((r) => ({ t: r.t.toISOString(), zone: r.zone })),
    ...bare.map((r) => ({ t: r.t.toISOString(), geoZone: geoZoneOf(r.lat, r.lon) })),
  ].sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
}

const dateOf = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);

async function flightsIn(userId: string, from: Date, to: Date): Promise<TimelineFlight[]> {
  const rows = await prisma.flight.findMany({
    where: {
      userId,
      departureTime: { lt: to },
      OR: [{ arrivalTime: { gte: from } }, { arrivalTime: null }],
    },
    select: {
      departureTime: true,
      arrivalTime: true,
      depTimezone: true,
      arrTimezone: true,
      depTimeSemantics: true,
    },
  });
  return rows.map((f) => {
    const semantics =
      f.depTimeSemantics === "LEGACY_FAKE_UTC" ||
      f.depTimeSemantics === "DATE_ONLY" ||
      f.depTimeSemantics === "UNKNOWN"
        ? f.depTimeSemantics
        : "REAL";
    return {
      semantics,
      depAt: f.departureTime?.toISOString() ?? null,
      arrAt: f.arrivalTime?.toISOString() ?? null,
      depZone: f.depTimezone,
      arrZone: f.arrTimezone,
      date: dateOf(f.departureTime),
    };
  });
}

async function entriesIn(userId: string, from: Date, to: Date): Promise<TimelineEntry[]> {
  const dayFrom = new Date(from.getTime() - 2 * DAY_MS);
  const dayTo = new Date(to.getTime() + 2 * DAY_MS);
  const [stops, stays, trips] = await Promise.all([
    prisma.cruiseStop.findMany({
      where: {
        cruise: { userId },
        OR: [
          { stopDate: { gte: dayFrom, lt: dayTo } },
          { isAtSea: true, date: { gte: dayFrom, lt: dayTo } },
        ],
      },
      select: {
        isAtSea: true,
        date: true,
        stopDate: true,
        stopZone: true,
        arrivalUtc: true,
        departureUtc: true,
      },
    }),
    prisma.lodgingStay.findMany({
      where: {
        userId,
        stayZone: { not: null },
        status: { not: "cancelled" },
        checkInDate: { lt: dayTo },
        checkOutDate: { gte: dayFrom },
      },
      select: {
        stayZone: true,
        checkInDate: true,
        checkOutDate: true,
        checkInAt: true,
        checkOutAt: true,
      },
    }),
    prisma.trip.findMany({
      where: { userId, startDay: { lt: dayTo }, endDay: { gte: dayFrom } },
      select: { startDay: true, endDay: true },
    }),
  ]);
  const out: TimelineEntry[] = [];
  for (const s of stops) {
    if (s.isAtSea) {
      const date = dateOf(s.date ?? s.stopDate);
      if (date) out.push({ kind: "seaDay", zone: null, fromDate: date, lastDate: date });
      continue;
    }
    const date = dateOf(s.stopDate);
    if (!s.stopZone || !date) continue;
    out.push({
      kind: "cruiseStop",
      zone: s.stopZone,
      fromAt: s.arrivalUtc && s.departureUtc ? s.arrivalUtc.toISOString() : null,
      untilAt: s.arrivalUtc && s.departureUtc ? s.departureUtc.toISOString() : null,
      fromDate: date,
      lastDate: date,
    });
  }
  for (const s of stays) {
    out.push({
      kind: "lodging",
      zone: s.stayZone,
      fromAt: s.checkInAt?.toISOString() ?? null,
      untilAt: s.checkOutAt?.toISOString() ?? null,
      fromDate: dateOf(s.checkInDate),
      lastDate: dateOf(s.checkOutDate),
    });
  }
  for (const t of trips) {
    // A trip covers time without naming a zone: it lets the last evidence carry.
    out.push({
      kind: "trip",
      zone: null,
      fromDate: dateOf(t.startDay),
      lastDate: dateOf(t.endDay),
    });
  }
  return out;
}

/** The home zone history; an account without spans falls back to its profile zone since ever. */
export async function homeSpansFor(userId: string): Promise<HomeSpan[]> {
  const spans = await homeSpansOf(userId);
  if (spans.length > 0) return spans;
  return [{ fromAt: null, zone: (await profileZoneOf(userId)).zone }];
}

/** The account's day rules: its cutover (the start of history once the whole-history re-cut ran). */
export async function dayRulesOf(userId: string): Promise<DayRules> {
  const cutover = await prisma.dayRuleSpan.findFirst({
    where: { userId, kind: "cutover" },
    select: { fromAt: true },
  });
  return { cutoverAt: cutover ? cutover.fromAt.toISOString() : null };
}

/** True when every instant up to `untilMs` is under the legacy rule: no evidence is needed. */
export function allLegacy(rules: DayRules, untilMs: number): boolean {
  return Boolean(rules.cutoverAt) && untilMs <= Date.parse(rules.cutoverAt!);
}

/**
 * The evidence for asking about instants in `[fromMs, untilMs)`: everything in
 * the band widened by the chain's lookback. A band wholly under the legacy
 * rule reads home spans only.
 */
export async function loadTimeline(
  userId: string,
  fromMs: number,
  untilMs: number,
  rules: DayRules
): Promise<Timeline> {
  const homeSpans = await homeSpansFor(userId);
  if (allLegacy(rules, untilMs)) return { homeSpans };
  const from = new Date(fromMs - LOOKBACK_MS - HOUR_MS);
  const to = new Date(untilMs);
  const [points, flights, entries] = await Promise.all([
    pointsIn(userId, from, to),
    flightsIn(userId, from, to),
    entriesIn(userId, from, to),
  ]);
  return { points, flights, entries, homeSpans };
}

/**
 * Slack around a band when flights and entries are cut to it: a civil date is read in its own
 * zone (up to 14 h either side of UTC) and a legacy fake-UTC flight moves by its wall offset, so
 * two days keep every flight and entry that can touch the band, at a coarse price.
 */
const ENTRY_SLACK_MS = 2 * DAY_MS;

const civilStartMs = (date: string | null | undefined): number | null => {
  if (!date) return null;
  const v = Date.parse(`${date}T00:00:00.000Z`);
  return Number.isFinite(v) ? v : null;
};

const instantMs = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const v = Date.parse(iso);
  return Number.isFinite(v) ? v : null;
};

/** Keeps an item unless its coarse extent lies wholly outside `[lo, hi]`; an unknown extent is kept. */
const touches = (from: number | null, until: number | null, lo: number, hi: number): boolean =>
  from === null || until === null || (from <= hi && until >= lo);

function flightTouches(f: TimelineFlight, lo: number, hi: number): boolean {
  if (f.semantics === "DATE_ONLY") {
    const day = civilStartMs(f.date);
    return touches(day, day === null ? null : day + 3 * DAY_MS, lo, hi);
  }
  return touches(instantMs(f.depAt), instantMs(f.arrAt), lo, hi);
}

function entryTouches(e: TimelineEntry, lo: number, hi: number): boolean {
  // A sea day keeps the clock of the last port before it, however far back that is, so the
  // ports are never cut; they are few.
  if (e.kind === "cruiseStop") return true;
  const from = instantMs(e.fromAt) ?? civilStartMs(e.fromDate);
  const lastDay = civilStartMs(e.lastDate);
  const until = instantMs(e.untilAt) ?? (lastDay === null ? null : lastDay + DAY_MS);
  return touches(from, until, lo, hi);
}

/**
 * The part of a loaded timeline a band reads: its points bisected out of the sorted list, its
 * flights and entries cut to the band with slack. Cutting only the points left every flight and
 * stay of a long read in every day's chain, which made a whole-history read quadratic: on a
 * prod-sized account (about 4,400 days) the re-cut's inferred rebuild held the event loop for
 * over an hour (2.9.0-rc.2 on the RC server, 2026-12-06).
 */
export function sliceTimeline(tl: Timeline, fromMs: number, untilMs: number): Timeline {
  const lo = fromMs - LOOKBACK_MS - HOUR_MS;
  const hi = untilMs;
  const out: Timeline = { ...tl };
  const points = tl.points;
  if (points) {
    const loKey = new Date(lo).toISOString();
    const hiKey = new Date(hi).toISOString();
    const bound = (key: string): number => {
      let a = 0;
      let b = points.length;
      while (a < b) {
        const m = (a + b) >> 1;
        if (points[m].t < key) a = m + 1;
        else b = m;
      }
      return a;
    };
    out.points = points.slice(bound(loKey), bound(hiKey));
  }
  const slo = lo - ENTRY_SLACK_MS;
  const shi = hi + ENTRY_SLACK_MS;
  if (tl.flights) out.flights = tl.flights.filter((f) => flightTouches(f, slo, shi));
  if (tl.entries) out.entries = tl.entries.filter((e) => entryTouches(e, slo, shi));
  return out;
}
