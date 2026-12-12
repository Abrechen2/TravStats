import { prisma } from "../../../db";
import { Prisma } from "../../../prisma";
import logger from "../../../utils/logger";
import { yieldToRequests } from "../../jobs/yieldToRequests";
import { travTrackInstanceOn } from "../availability";
import { markAllPointDaysDirty, TRAVEL_DAY_BITS, utcDayOf } from "../dirtyDays";
import { takeTravTrackLock } from "../lock";

/**
 * The one-off re-cut of an account's WHOLE history to the travel-local day (ADR 0004, owner
 * 2026-12-06). Migration `20261206120000_travel_local_day_whole_history` moved every cutover to
 * the start of history and seeded one `travel_day_recuts` row per account; this walks each row
 * through `pending -> marked -> done`:
 *
 *  - `pending`: remember which (date, country) pairs the rule-dependent country days hold, mark
 *    every day with points dirty — for the projections that read the cut (`TRAVEL_DAY_BITS`) —
 *    through the ordinary dirty-day machinery and ask for the inferred country days to be
 *    rebuilt. The 15-minute projections (`travTrackProjectionScheduler.ts`) then re-derive country
 *    days, months and sources with their own budgets, pacing and backoff — there is no parallel
 *    projection path here.
 *  - `marked`: once no day marked at the start owes those projections any more, diff the pairs and record how
 *    many dates moved (`daysChanged`), with a log line.
 *
 * Every step is a state in the database, so a restart resumes and a second run changes nothing.
 * Dawarich country days carry no positions and stay UTC: they are not part of the pairs.
 */

/** The sources whose rows depend on the cut: Dawarich's and the rest are UTC and never move. */
const RULE_DEPENDENT_SOURCES = ["travtrack", "travtrack-inferred"];
/** A re-cut still `marked` after this long is logged as stalled; it is never closed with a guess. */
export const STALL_MS = 14 * 24 * 60 * 60_000;
/** Accounts advanced per run; the rest wait for the next one. */
export const ACCOUNTS_PER_RUN = 20;

export type RecutStep = "waiting" | "marked" | "done" | "none";

async function pairsOf(userId: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ pair: string }[]>`
    SELECT DISTINCT to_char(date, 'YYYY-MM-DD') || '|' || country_code AS pair
      FROM country_days
     WHERE user_id = ${userId} AND source = ANY(${RULE_DEPENDENT_SOURCES}::text[])`;
  return rows.map((r) => r.pair);
}

/** Distinct dates on which the two sets of pairs disagree. */
export function changedDates(before: readonly string[], after: readonly string[]): number {
  const b = new Set(before);
  const a = new Set(after);
  const dates = new Set<string>();
  for (const p of b) if (!a.has(p)) dates.add(p.slice(0, 10));
  for (const p of a) if (!b.has(p)) dates.add(p.slice(0, 10));
  return dates.size;
}

/** Days marked on or before `startedDay` that a projection of the cut still owes. */
async function owedDays(userId: string, startedDay: string): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM travtrack_dirty_days
     WHERE user_id = ${userId} AND day <= ${startedDay}::date
       AND (done & ${TRAVEL_DAY_BITS}) <> ${TRAVEL_DAY_BITS}`;
  return Number(rows[0]?.n ?? 0n);
}

async function mark(userId: string): Promise<RecutStep> {
  const settings = await prisma.userSettings.findUnique({
    where: { userId },
    select: { locationProvider: true },
  });
  // An account on another provider is never recomputed (owner rule 2026-10-25), so its row stays
  // `pending` and is marked the day it returns to TravTrack: closing it now would leave the old
  // UTC rows beside local-time reads for good.
  if (settings?.locationProvider !== "travtrack") return "waiting";
  if (!(await travTrackInstanceOn())) return "waiting";
  const before = await pairsOf(userId);
  await prisma.$transaction(
    async (tx) => {
      await takeTravTrackLock(tx, userId);
      await markAllPointDaysDirty(tx, userId, TRAVEL_DAY_BITS);
      await tx.travTrackDerivationState.upsert({
        where: { userId },
        create: { userId, inferredRebuildDue: true },
        update: { inferredRebuildDue: true },
      });
      const startedAt = new Date();
      // What the progress counts: the days just marked (all of them owe the projections now).
      const owed = await tx.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM travtrack_dirty_days
         WHERE user_id = ${userId} AND day <= ${utcDayOf(startedAt.getTime())}::date
           AND (done & ${TRAVEL_DAY_BITS}) <> ${TRAVEL_DAY_BITS}`;
      await tx.travelDayRecut.update({
        where: { userId },
        data: {
          status: "marked",
          before,
          startedAt,
          daysTotal: Number(owed[0]?.n ?? 0n),
          daysDone: 0,
        },
      });
    },
    { timeout: 120_000 }
  );
  logger.info({ operation: "travelDayRecut.marked", userId, pairs: before.length });
  return "marked";
}

/** The progress counter the Hintergrundaufgaben page reads: days no longer owed, never above the total. */
async function recordProgress(userId: string, owed: number): Promise<void> {
  const row = await prisma.travelDayRecut.findUnique({
    where: { userId },
    select: { daysTotal: true },
  });
  if (row?.daysTotal == null) return;
  await prisma.travelDayRecut.update({
    where: { userId },
    data: { daysDone: Math.max(0, Math.min(row.daysTotal, row.daysTotal - owed)) },
  });
}

async function finish(
  userId: string,
  startedAt: Date,
  before: string[],
  now: Date
): Promise<RecutStep> {
  const startedDay = utcDayOf(startedAt.getTime());
  const [owedCount, state] = await Promise.all([
    owedDays(userId, startedDay),
    prisma.travTrackDerivationState.findUnique({
      where: { userId },
      select: { inferredRebuildDue: true },
    }),
  ]);
  const stalled = now.getTime() - startedAt.getTime() > STALL_MS;
  const pending = owedCount > 0 || state?.inferredRebuildDue === true;
  if (pending) {
    await recordProgress(userId, owedCount);
    // Switched off or failing projections: the baseline stays, so the count is true once they run.
    if (stalled) logger.warn({ operation: "travelDayRecut.stalled", userId });
    return "waiting";
  }
  const daysChanged = changedDates(before, await pairsOf(userId));
  const total = (await prisma.travelDayRecut.findUnique({ where: { userId } }))?.daysTotal ?? null;
  await prisma.travelDayRecut.update({
    where: { userId },
    data: {
      status: "done",
      daysChanged,
      before: Prisma.DbNull,
      finishedAt: now,
      daysDone: total,
    },
  });
  logger.info({ operation: "travelDayRecut.done", userId, daysChanged });
  return "done";
}

/** Moves one account one step. */
export async function advanceWholeHistoryRecut(
  userId: string,
  now: Date = new Date()
): Promise<RecutStep> {
  const row = await prisma.travelDayRecut.findUnique({ where: { userId } });
  if (!row || row.status === "done") return "none";
  if (row.status === "pending") return mark(userId);
  const before = Array.isArray(row.before) ? (row.before as string[]) : [];
  return finish(userId, row.startedAt ?? now, before, now);
}

/** One run of the job: every account still owing a re-cut, one after another, paced. */
export async function runWholeHistoryRecut(
  now: Date = new Date()
): Promise<{ accounts: number; stillOpen: number }> {
  const open = await prisma.travelDayRecut.findMany({
    where: { status: { not: "done" } },
    select: { userId: true, status: true },
  });
  // Marked accounts only cost a few queries; the marking itself is the heavy step, so a run
  // takes a random few of them and a failing account cannot starve the others.
  const marked = open.filter((r) => r.status === "marked");
  const pending = open
    .filter((r) => r.status === "pending")
    .sort(() => Math.random() - 0.5)
    .slice(0, ACCOUNTS_PER_RUN);
  const rows = [...marked, ...pending];
  for (const { userId } of rows) {
    try {
      await advanceWholeHistoryRecut(userId, now);
    } catch (error) {
      logger.warn({
        operation: "travelDayRecut.failed",
        userId,
        errorName: error instanceof Error ? error.name : "unknown",
      });
    }
    await yieldToRequests();
  }
  const stillOpen = await prisma.travelDayRecut.count({ where: { status: { not: "done" } } });
  return { accounts: rows.length, stillOpen };
}
