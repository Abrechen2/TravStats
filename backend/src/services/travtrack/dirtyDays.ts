/**
 * The UTC days of an account's TravTrack history that a projection has still
 * to (re)derive (TravTrack plan E1 table, E6). A day is marked whenever a
 * point of it is stored or removed: `version` is raised and `done` — a bitmask
 * of the projections that ran on that version — is cleared. A projection
 * acknowledges a day by setting its bit, and only for the version it read, so
 * a point stored meanwhile makes the day run again rather than be lost.
 *
 * Holds days, never positions.
 */
import { prisma, type DbTransaction } from "../../db";
import { MAX_JUMP_STEP_MS, MAX_MASKED_RUN } from "../locationEvidence/anomaly";

/** `done` bit of the country-day projection (E6). */
export const COUNTRY_DAYS_BIT = 1;
/** Both explored levels. Replaces legacy bit 2 so existing days backfill through
 * the scheduler's account/day budgets, pacing, locks and retry protocol. */
export const EXPLORED_BIT = 64;
/** `done` bit of the monthly values (L3): the day's month was recomputed for this version. */
export const MONTHS_BIT = 4;
/** `done` bit of the place-visit suggestions read from the day's stops (`visits/project.ts`). */
export const VISITS_BIT = 8;
/** `done` bit of the best-source resolution (`bestSource/store.ts`): the day's sources were scored. */
export const SOURCES_BIT = 16;

/**
 * `done` bit of the time-at-places rebuild (`services/timeAtPlaces/`, spec 2026-11-29). Kept OUT
 * of `ALL_PROJECTION_BITS` on purpose: it runs nightly in the heavy slot, not in the 15-minute
 * projection, which would otherwise see a day as unfinished all day long.
 */
export const TIME_AT_PLACES_BIT = 32;

/** Every projection's bit: a day with any of them unset still has work. */
export const ALL_PROJECTION_BITS =
  COUNTRY_DAYS_BIT | EXPLORED_BIT | MONTHS_BIT | VISITS_BIT | SOURCES_BIT;

/**
 * The projections whose rows depend on where a day is cut (ADR 0004): country days, the months
 * and the best source read the travel-local day; explored cells and place visits do not. The
 * whole-history re-cut reopens and waits for these only — with every bit it waited on the visits,
 * five days a run newest first, and ten years of history needed about eight days (RC, 07.12.2026).
 */
export const TRAVEL_DAY_BITS = COUNTRY_DAYS_BIT | MONTHS_BIT | SOURCES_BIT;

/** Every bit a day can carry, the nightly time-at-places one included: clearing them all is `done = 0`. */
const ALL_DONE_BITS = ALL_PROJECTION_BITS | TIME_AT_PLACES_BIT;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/**
 * How many fixes of each device beyond a day's edge a projection reads as
 * context: the longest masked run and the fix that closes it. With them the
 * anomaly mask judges a run across midnight as one continuous read would.
 */
export const CONTEXT_FIXES = MAX_MASKED_RUN + 1;
/** No fix further than a jump's longest step beyond the edge is context. */
export const CONTEXT_SPAN_MS = MAX_JUMP_STEP_MS;

/** The UTC calendar day of an instant, `YYYY-MM-DD`. */
export const utcDayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The distinct UTC days of these instants, oldest first. */
export function utcDaysOf(instants: Iterable<number>): string[] {
  const days = new Set<string>();
  for (const ms of instants) if (Number.isFinite(ms)) days.add(utcDayOf(ms));
  return [...days].sort();
}

/** Owes these days to the month projection again, and to no other (a display choice changed). */
export async function markMonthsDirty(
  tx: DbTransaction,
  userId: string,
  days: readonly string[]
): Promise<void> {
  const valid = days.filter((d) => DAY.test(d));
  await tx.$executeRaw`
    UPDATE travtrack_dirty_days SET done = done & ~${MONTHS_BIT}::int
     WHERE user_id = ${userId} AND day = ANY(${valid}::date[])`;
}

/** Marks days dirty for every projection: a new row at version 1, an existing one raised. */
export async function markTravTrackDaysDirty(
  tx: DbTransaction,
  userId: string,
  days: readonly string[]
): Promise<void> {
  const valid = [...new Set(days)].filter((d) => DAY.test(d)).sort();
  if (valid.length === 0) return;
  await tx.$executeRaw`
    INSERT INTO travtrack_dirty_days (user_id, day, version, done)
    SELECT ${userId}, d::date, 1, 0 FROM unnest(${valid}::text[]) AS d
    ON CONFLICT (user_id, day)
    DO UPDATE SET version = travtrack_dirty_days.version + 1, done = 0`;
}

/**
 * Marks dirty every UTC day on which this account holds a TravTrack point: for every projection,
 * or only for `bits` — the others keep what they acknowledged. A day without a row yet is owed
 * everything either way.
 */
export async function markAllPointDaysDirty(
  tx: DbTransaction,
  userId: string,
  bits: number = ALL_DONE_BITS
): Promise<number> {
  // `t` is a TIMESTAMP holding UTC, so its date is the UTC day. A loose index
  // scan on (user_id, t, seq): one probe per day with points, jumping to the
  // next midnight, instead of a `SELECT DISTINCT t::date` over every point
  // (perf audit 2026-11, item 6).
  return tx.$executeRaw`
    WITH RECURSIVE days(day) AS (
      SELECT (SELECT min(t)::date FROM travtrack_points WHERE user_id = ${userId})
      UNION ALL
      SELECT (SELECT p.t::date FROM travtrack_points p
               WHERE p.user_id = ${userId} AND p.t >= (days.day + 1)::timestamp
               ORDER BY p.t LIMIT 1)
        FROM days WHERE days.day IS NOT NULL
    )
    INSERT INTO travtrack_dirty_days (user_id, day, version, done)
    SELECT ${userId}, day, 1, 0 FROM days WHERE day IS NOT NULL
    ON CONFLICT (user_id, day)
    DO UPDATE SET version = travtrack_dirty_days.version + 1,
                  done = travtrack_dirty_days.done & ~${bits}::int`;
}

/** Days after a point's UTC day its zone evidence can govern (the 7-day `carried` cap, plus a day). */
export const ZONE_EVIDENCE_AFTER_DAYS = 8;
/** Days before: a travel-local day overlaps up to three UTC days (UTC-12 .. UTC+14). */
export const ZONE_EVIDENCE_BEFORE_DAYS = 1;
/** UTC+14: where a calendar day begins first. */
const EARLIEST_ZONE_AHEAD_MS = 14 * 60 * 60 * 1000;

/**
 * Every UTC day a stored or removed point (or any evidence of the zone timeline) can change the
 * travel-local windows of (ADR 0004): D-1 .. D+8 for each named day D. A superset is cheap, a
 * missing day is a stale window.
 *
 * Point writers pass `nowMs`: a day that has not begun anywhere on Earth (UTC+14) holds no points
 * to re-cut and only inflated `derivationProgress` (forgejo#457), so it is left out; a named day
 * itself always stays. Zone completion passes none: a confirmed zone may belong to a future booking.
 */
export function zoneEvidenceDays(days: readonly string[], nowMs?: number): string[] {
  const latestBegun = nowMs === undefined ? null : utcDayOf(nowMs + EARLIEST_ZONE_AHEAD_MS);
  const out = new Set<string>();
  for (const day of days) {
    if (!DAY.test(day)) continue;
    const ms = Date.parse(`${day}T00:00:00.000Z`);
    for (let k = -ZONE_EVIDENCE_BEFORE_DAYS; k <= ZONE_EVIDENCE_AFTER_DAYS; k++) {
      const marked = utcDayOf(ms + k * DAY_MS);
      if (k <= 0 || latestBegun === null || marked <= latestBegun) out.add(marked);
    }
  }
  return [...out].sort();
}

/**
 * Marks every UTC day from `fromMs` on that holds a point dirty: a new home zone re-cuts the
 * days from its `fromAt` and never the days before it.
 */
export async function markPointDaysDirtyFrom(
  tx: DbTransaction,
  userId: string,
  fromMs: number
): Promise<number> {
  const from = new Date(Math.max(0, fromMs - DAY_MS));
  return tx.$executeRaw`
    WITH RECURSIVE days(day) AS (
      SELECT (SELECT min(t)::date FROM travtrack_points WHERE user_id = ${userId} AND t >= ${from})
      UNION ALL
      SELECT (SELECT p.t::date FROM travtrack_points p
               WHERE p.user_id = ${userId} AND p.t >= (days.day + 1)::timestamp
               ORDER BY p.t LIMIT 1)
        FROM days WHERE days.day IS NOT NULL
    )
    INSERT INTO travtrack_dirty_days (user_id, day, version, done)
    SELECT ${userId}, day, 1, 0 FROM days WHERE day IS NOT NULL
    ON CONFLICT (user_id, day)
    DO UPDATE SET version = travtrack_dirty_days.version + 1, done = 0`;
}

/**
 * The days a removal of `days` makes unusable: the days themselves and both
 * neighbours, whose projection read the removed points as edge context
 * (`CONTEXT_FIXES`). Their derived rows go with the removal, and every open
 * question resting on one of them goes too (E5, `invalidate.ts`).
 */
export function removalDays(days: readonly string[]): string[] {
  const out = new Set<string>();
  for (const day of days) {
    if (!DAY.test(day)) continue;
    const ms = Date.parse(`${day}T00:00:00.000Z`);
    out.add(utcDayOf(ms - DAY_MS));
    out.add(day);
    out.add(utcDayOf(ms + DAY_MS));
  }
  return [...out].sort();
}

/**
 * The days of `[fromDay, untilDay]` (inclusive) whose `bit` is not set on
 * their current version: rows derived for them may be stale, so nothing reads
 * them until the projection ran again. In `tx` when given, so a check under
 * the TravTrack lock sees what committed before it.
 */
export async function unprojectedDaysIn(
  userId: string,
  bit: number,
  fromDay: string,
  untilDay: string,
  tx: DbTransaction | typeof prisma = prisma
): Promise<Set<string>> {
  const rows = await tx.$queryRaw<{ day: Date }[]>`
    SELECT day FROM travtrack_dirty_days
     WHERE user_id = ${userId} AND (done & ${bit}) = 0
       AND day >= ${fromDay}::date AND day <= ${untilDay}::date`;
  return new Set(rows.map((r) => r.day.toISOString().slice(0, 10)));
}

export type DirtyDay = { day: string; version: bigint };

/** Days whose `bit` is not set on their current version, oldest first. */
export async function pendingDirtyDays(
  userId: string,
  bit: number,
  limit: number,
  tx: DbTransaction | typeof prisma = prisma
): Promise<DirtyDay[]> {
  const rows = await tx.$queryRaw<{ day: Date; version: bigint }[]>`
    SELECT day, version FROM travtrack_dirty_days
     WHERE user_id = ${userId} AND (done & ${bit}) = 0
     ORDER BY day ASC LIMIT ${limit}`;
  return rows.map((r) => ({ day: r.day.toISOString().slice(0, 10), version: r.version }));
}

/** Sets `bit` on the day if it is still at `version`; false when it was marked again meanwhile. */
export async function ackDirtyDay(
  tx: DbTransaction,
  userId: string,
  { day, version }: DirtyDay,
  bit: number
): Promise<boolean> {
  const count = await tx.$executeRaw`
    UPDATE travtrack_dirty_days SET done = done | ${bit}
     WHERE user_id = ${userId} AND day = ${day}::date AND version = ${version}`;
  return count > 0;
}

/**
 * The neighbouring days whose projection reads these freshly stored points as
 * context (`CONTEXT_FIXES` of a device beyond the edge, within
 * `CONTEXT_SPAN_MS`): their masking may change, so they are marked too. Asked
 * after the insert, per device and day.
 */
export async function neighbourDaysOf(
  tx: DbTransaction,
  userId: string,
  points: readonly { tMs: number; deviceId: string | null }[]
): Promise<string[]> {
  const groups = new Map<
    string,
    { deviceId: string | null; day: number; min: number; max: number }
  >();
  for (const p of points) {
    const day = Math.floor(p.tMs / DAY_MS) * DAY_MS;
    const key = `${p.deviceId ?? ""} ${day}`;
    const g = groups.get(key);
    if (g) {
      g.min = Math.min(g.min, p.tMs);
      g.max = Math.max(g.max, p.tMs);
    } else groups.set(key, { deviceId: p.deviceId, day, min: p.tMs, max: p.tMs });
  }
  const days = new Set<string>();
  for (const g of groups.values()) {
    const next = g.day + DAY_MS;
    const [{ before, after }] = await tx.$queryRaw<{ before: bigint; after: bigint }[]>`
      SELECT
        count(*) FILTER (WHERE t >= ${new Date(g.day)} AND t < ${new Date(g.min)}) AS before,
        count(*) FILTER (WHERE t > ${new Date(g.max)} AND t < ${new Date(next)}) AS after
        FROM travtrack_points
       WHERE user_id = ${userId} AND device_id IS NOT DISTINCT FROM ${g.deviceId}
         AND t >= ${new Date(g.day)} AND t < ${new Date(next)}`;
    if (before < BigInt(CONTEXT_FIXES) && g.min - g.day < CONTEXT_SPAN_MS) {
      days.add(utcDayOf(g.day - DAY_MS));
    }
    if (after < BigInt(CONTEXT_FIXES) && next - g.max <= CONTEXT_SPAN_MS) days.add(utcDayOf(next));
  }
  return [...days].sort();
}

/**
 * `[from, until)` a projection of the day `[dayStart, dayEnd)` reads: the day,
 * plus each device's last `CONTEXT_FIXES` before it and first after it, within
 * `CONTEXT_SPAN_MS`.
 */
export async function contextWindow(
  userId: string,
  dayStart: Date,
  dayEnd: Date,
  tx: DbTransaction | typeof prisma = prisma
): Promise<{ fromMs: number; untilMs: number }> {
  const [{ from_t: fromT }] = await tx.$queryRaw<{ from_t: Date | null }[]>`
    SELECT min(t) AS from_t FROM (
      SELECT t, row_number() OVER (PARTITION BY device_id ORDER BY t DESC) AS rn
        FROM travtrack_points
       WHERE user_id = ${userId} AND t < ${dayStart}
         AND t >= ${new Date(dayStart.getTime() - CONTEXT_SPAN_MS)}) x
     WHERE rn <= ${CONTEXT_FIXES}`;
  const [{ until_t: untilT }] = await tx.$queryRaw<{ until_t: Date | null }[]>`
    SELECT max(t) AS until_t FROM (
      SELECT t, row_number() OVER (PARTITION BY device_id ORDER BY t ASC) AS rn
        FROM travtrack_points
       WHERE user_id = ${userId} AND t >= ${dayEnd}
         AND t < ${new Date(dayEnd.getTime() + CONTEXT_SPAN_MS)}) x
     WHERE rn <= ${CONTEXT_FIXES}`;
  return {
    fromMs: fromT ? fromT.getTime() : dayStart.getTime(),
    untilMs: untilT ? untilT.getTime() + 1 : dayEnd.getTime(),
  };
}
