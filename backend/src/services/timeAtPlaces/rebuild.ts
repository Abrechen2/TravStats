import { prisma } from "../../db";
import { Prisma } from "../../prisma";
import { profileZoneOf } from "../../shared/time/profileZone";
import { localDay } from "../../shared/time/instant";
import { toDbDate } from "../../shared/time/localDate";
import { zoneOf } from "../../shared/time/zoneOf";
import {
  addDays,
  attribute,
  dayTotals,
  deriveSessions,
  measuredPieces,
  TIME_AT_PLACES_RULE_VERSION,
  type CountedSession,
  type Fix,
  type Piece,
  type Tier,
} from "../../shared/timeAtPlaces";
import { SOURCES_BIT, TIME_AT_PLACES_BIT } from "../travtrack/dirtyDays";
import { readSafeTravTrack } from "../travtrack/readSafe";
import logger from "../../utils/logger";
import { loadCandidates } from "./candidates";
import { inputFingerprint } from "./fingerprint";
import { markAllDaysForTimeAtPlaces } from "./invalidate";

/**
 * The time-at-places rebuild (spec 2026-11-29): derives the sessions of an
 * account's dirty UTC days from the privacy-safe, best-source stream and
 * rewrites the local-day totals around them. A day waits until the best-source
 * resolution scored it (`SOURCES_BIT`), so it is never read from a stream
 * about to change. Idempotent: a chunk owns the sessions that START in it.
 */

/** Days one account rebuilds per run at most; the rest waits for the next run. */
export const DAYS_PER_RUN = 120;
/** Days read in one go. */
export const CHUNK_DAYS = 7;
/** Context read either side of a chunk: a session crossing its edge, and every zone's local day. */
export const CONTEXT_MS = 48 * 3_600_000;
/** Fixes one chunk reads at most. */
export const READ_CAP = 200_000;

const DAY_MS = 86_400_000;
const dayStartMs = (day: string) => Date.parse(`${day}T00:00:00.000Z`);

type Pending = { day: string; version: bigint };

async function pendingDays(userId: string, limit: number): Promise<Pending[]> {
  const rows = await prisma.$queryRaw<{ day: Date; version: bigint }[]>`
    SELECT day, version FROM travtrack_dirty_days
     WHERE user_id = ${userId} AND (done & ${SOURCES_BIT}) <> 0 AND (done & ${TIME_AT_PLACES_BIT}) = 0
     ORDER BY day ASC LIMIT ${limit}`;
  return rows.map((r) => ({ day: r.day.toISOString().slice(0, 10), version: r.version }));
}

/** Contiguous runs of days, cut into chunks of at most `CHUNK_DAYS`. */
export function chunksOf(days: readonly Pending[]): Pending[][] {
  const out: Pending[][] = [];
  for (const d of days) {
    const last = out[out.length - 1];
    const prev = last?.[last.length - 1];
    if (last && prev && addDays(prev.day, 1) === d.day && last.length < CHUNK_DAYS) last.push(d);
    else out.push([d]);
  }
  return out;
}

const zoneCache = new Map<string, string | null>();
function zoneAt(lat: number, lon: number): string | null {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  if (!zoneCache.has(key)) {
    try {
      zoneCache.set(key, zoneOf({ lat, lon }));
    } catch {
      zoneCache.set(key, null);
    }
  }
  return zoneCache.get(key) ?? null;
}

const toCounted = (r: {
  id: string;
  fromAt: Date;
  untilAt: Date;
  pieces: unknown;
  zone: string;
  tier: string;
  category: string | null;
  fixedPlaceId: string | null;
  placeId: string | null;
  stayId: string | null;
  customer: string | null;
  purpose: string | null;
  purposeKey: string | null;
  tripId: string | null;
}): CountedSession => ({
  id: r.id,
  fromMs: r.fromAt.getTime(),
  untilMs: r.untilAt.getTime(),
  pieces: (Array.isArray(r.pieces) ? r.pieces : []) as Piece[],
  zone: r.zone,
  tier: r.tier as Tier,
  category: r.category,
  fixedPlaceId: r.fixedPlaceId,
  placeId: r.placeId,
  stayId: r.stayId,
  customer: r.customer,
  purpose: r.purpose,
  purposeKey: r.purposeKey,
  tripId: r.tripId,
});

const json = (v: unknown) => v as unknown as Prisma.InputJsonValue;

async function rebuildChunk(userId: string, chunk: Pending[], profileZone: string) {
  const first = chunk[0].day;
  const last = chunk[chunk.length - 1].day;
  let ownFrom = dayStartMs(first);
  const ownUntil = dayStartMs(last) + DAY_MS;
  // A stored session crossing into the chunk is re-derived whole: the chunk owns it from its start.
  const crossing = await prisma.timeAtPlaceSession.findFirst({
    where: { userId, fromAt: { lt: new Date(ownFrom) }, untilAt: { gt: new Date(ownFrom) } },
    orderBy: { fromAt: "asc" },
    select: { fromAt: true },
  });
  if (crossing) ownFrom = crossing.fromAt.getTime();
  const read = { fromMs: ownFrom - CONTEXT_MS, untilMs: ownUntil + CONTEXT_MS };
  const safe = await readSafeTravTrack(userId, read, READ_CAP);
  const truncated = safe.next !== null;
  const segments: Fix[][] = safe.segments.map((seg) =>
    seg.map(([tMs, lat, lon, accuracyM]) => ({ tMs, lat, lon, accuracyM: accuracyM ?? null }))
  );
  const derived = deriveSessions(segments, safe.removedAtMs ?? [], [
    ...safe.deleted,
    ...safe.paused,
  ]);
  const candidates = await loadCandidates(userId, read, localDay(new Date(ownFrom), profileZone));
  const own = derived
    .filter((s) => s.fromMs >= ownFrom && s.fromMs < ownUntil)
    .map((s) => {
      const a = attribute(s, candidates);
      const placeZone = candidates.fixedPlaces.find((p) => p.id === a.fixedPlaceId)?.zone ?? null;
      const zone = placeZone ?? zoneAt(s.lat, s.lon) ?? profileZone;
      return {
        userId,
        fromAt: new Date(s.fromMs),
        untilAt: new Date(s.untilMs),
        pieces: json(s.pieces),
        measuredMs: s.measuredMs,
        coverage: s.measuredMs / Math.max(1, s.untilMs - s.fromMs),
        zone,
        lat: s.lat,
        lon: s.lon,
        tier: a.tier,
        conflict: a.conflict,
        category: a.category,
        label: a.label,
        fixedPlaceId: a.fixedPlaceId,
        placeId: a.placeId,
        visitId: a.visitId,
        stayId: a.stayId,
        customer: a.customer,
        purpose: a.purpose,
        purposeKey: a.purposeKey,
        purposeSource: a.purposeSource,
        tripId: a.tripId,
        fixCount: s.fixCount,
        confidence: a.confidence,
        provenance: json({ medianAccuracyM: s.medianAccuracyM, truncated }),
        ruleVersion: TIME_AT_PLACES_RULE_VERSION,
      };
    });

  // Local days [first - 1, last + 1] lie wholly inside the read in every zone.
  const wanted = new Set<string>();
  for (let d = addDays(first, -1); d <= addDays(last, 1); d = addDays(d, 1)) wanted.add(d);
  const coverage = measuredPieces(safe.segments.map((seg) => seg.map(([tMs]) => ({ tMs }))));

  await prisma.$transaction(async (tx) => {
    await tx.timeAtPlaceSession.deleteMany({
      where: { userId, fromAt: { gte: new Date(ownFrom), lt: new Date(ownUntil) } },
    });
    if (own.length) await tx.timeAtPlaceSession.createMany({ data: own });
    const stored = await tx.timeAtPlaceSession.findMany({
      where: {
        userId,
        fromAt: { lt: new Date(read.untilMs) },
        untilAt: { gt: new Date(read.fromMs) },
      },
    });
    const totals = dayTotals(stored.map(toCounted), coverage, profileZone, wanted);
    await tx.timeAtPlaceDay.deleteMany({
      where: { userId, day: { in: [...wanted].map(toDbDate) } },
    });
    const rows = [...totals.entries()].map(([day, t]) => ({
      userId,
      day: toDbDate(day),
      coveredMs: Math.round(t.coveredMs),
      totals: json(t.totals),
      sessionIds: json(t.sessionIds),
      ruleVersion: TIME_AT_PLACES_RULE_VERSION,
    }));
    if (rows.length) await tx.timeAtPlaceDay.createMany({ data: rows });
    for (const p of chunk) {
      await tx.$executeRaw`
        UPDATE travtrack_dirty_days SET done = done | ${TIME_AT_PLACES_BIT}
         WHERE user_id = ${userId} AND day = ${p.day}::date AND version = ${p.version}`;
    }
  });
  return { sessions: own.length, truncated };
}

export type RebuildResult = { days: number; sessions: number; truncated: boolean; reset: boolean };

/** Rule version or inputs changed: every day of the account is marked again. */
async function syncState(userId: string): Promise<boolean> {
  const fingerprint = await inputFingerprint(userId);
  const state = await prisma.timeAtPlaceState.findUnique({ where: { userId } });
  if (
    state &&
    state.ruleVersion === TIME_AT_PLACES_RULE_VERSION &&
    state.fingerprint === fingerprint
  ) {
    return false;
  }
  await markAllDaysForTimeAtPlaces(userId);
  const data = { ruleVersion: TIME_AT_PLACES_RULE_VERSION, fingerprint };
  await prisma.timeAtPlaceState.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
  return true;
}

export async function rebuildTimeAtPlaces(
  userId: string,
  opts: { maxDays?: number } = {}
): Promise<RebuildResult> {
  const reset = await syncState(userId);
  const { zone } = await profileZoneOf(userId);
  const days = await pendingDays(userId, opts.maxDays ?? DAYS_PER_RUN);
  let sessions = 0;
  let truncated = false;
  try {
    for (const chunk of chunksOf(days)) {
      const r = await rebuildChunk(userId, chunk, zone);
      sessions += r.sessions;
      truncated ||= r.truncated;
    }
    await prisma.timeAtPlaceState.update({
      where: { userId },
      data: { lastRunAt: new Date(), lastErrorKind: truncated ? "read" : null },
    });
  } catch (error) {
    await prisma.timeAtPlaceState
      .update({ where: { userId }, data: { lastRunAt: new Date(), lastErrorKind: "database" } })
      .catch(() => undefined);
    throw error;
  }
  if (truncated) logger.warn({ operation: "time_at_places_read_truncated", userId });
  return { days: days.length, sessions, truncated, reset };
}

/** Accounts with TravTrack days at all; each run takes those with work or changed inputs. */
export async function accountsWithDays(): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ user_id: string }[]>`
    SELECT DISTINCT user_id FROM travtrack_dirty_days`;
  return rows.map((r) => r.user_id);
}

/** The nightly run over every account; one account's failure never stops the others. */
export async function rebuildAllTimeAtPlaces(): Promise<{ accounts: number; failed: number }> {
  let failed = 0;
  const users = await accountsWithDays();
  for (const userId of users) {
    try {
      await rebuildTimeAtPlaces(userId);
    } catch (error) {
      failed++;
      logger.warn({ operation: "time_at_places_account_failed", userId, error });
    }
  }
  return { accounts: users.length, failed };
}
