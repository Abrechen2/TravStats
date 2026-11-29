/**
 * TravTrack projections (TravTrack plan E6): every 15 minutes, each account
 * on provider `travtrack` with dirty days — or with points the current country reducer has not seen —
 * gets its country days projected (`services/travtrack/countryProjection.ts`),
 * then its explored-map cells (`services/travtrack/explored/project.ts`, L1,
 * after a slice of any never-built zone raster, `explored/zoneCells.ts`)
 * and its monthly values (`services/travtrack/months/project.ts`, L3),
 * then its country questions asked (`services/locationEvidence/
 * countrySuggestions.ts`). Bounded per account by the projection's day budget
 * and the questions' cap (review focus 19).
 *
 * Only while the instance's TravTrack is on; switched off, nothing runs and the
 * dirty days wait. Accounts one after another, and a run never overlaps the
 * previous one. A tick takes at most `ACCOUNTS_PER_TICK` accounts and
 * `DAYS_PER_TICK` days; the next continues with the least recently run. No run at boot: the first slot comes within 15 minutes.
 */
import cron from "node-cron";
import type { ScheduledTask } from "node-cron";

import { prisma } from "../db";
import { COUNTRY_DAY_REDUCER_VERSION } from "../services/dawarich/countryDaySweep";
import { getCountryResolver } from "../services/geo/countryFromCoordinates";
import { countrySuggestions } from "../services/locationEvidence/countrySuggestions";
import { travTrackInstanceOn } from "../services/travtrack/availability";
import {
  PROJECTION_DAYS_PER_RUN,
  projectTravTrackCountryDays,
} from "../services/travtrack/countryProjection";
import {
  ALL_PROJECTION_BITS,
  COUNTRY_DAYS_BIT,
  EXPLORED_BIT,
  MONTHS_BIT,
  pendingDirtyDays,
} from "../services/travtrack/dirtyDays";
import { projectInferredCountryDays } from "../services/travtrack/silence/inferredCountryDays";
import { projectExploredCells } from "../services/travtrack/explored/project";
import { projectMonths } from "../services/travtrack/months/project";
import { CITY_LOOKUPS_PER_TICK } from "../services/travtrack/months/cities";
import {
  scheduledVisitSuggestions,
  VISIT_DAYS_PER_RUN,
} from "../services/travtrack/visits/project";
import { buildPendingZoneRasters } from "../services/travtrack/explored/zoneCells";
import { adaptivePacer, type Pace } from "../services/travtrack/imports/importPacing";
import { projectDaySources, SOURCE_DAYS_PER_RUN } from "../services/travtrack/bestSource/store";
import { scheduleTimeAtPlacesRun } from "../services/timeAtPlaces/backgroundRuns";
import logger from "../utils/logger";
import { schedulerZone } from "../shared/time/schedulerZone";

const CRON_EXPRESSION = "*/15 * * * *";

let schedulerTask: ScheduledTask | null = null;
let running = false;

export type ProjectionRunOptions = {
  /** Injected by tests so the boundary file is not needed. */
  countryAt?: (lat: number, lon: number) => string | null;
  /** The run's clock (backoff); now unless a test moves it. */
  now?: Date;
  /** The question step; `countrySuggestions` unless a test makes it fail. */
  suggest?: typeof countrySuggestions;
  /** The place-visit step; `scheduledVisitSuggestions` unless a test replaces it. */
  visits?: typeof scheduledVisitSuggestions;
  /** Accounts one tick takes at most. */
  maxAccounts?: number;
  /** Days one tick projects at most, over all its accounts. */
  maxDays?: number;
  /** Shared by the tick's accounts: cells sent to the geocoder at most (L3). */
  cityBudget?: { left: number };
  /**
   * The pause after each projected day or month: the cron passes `adaptivePacer()`, so a
   * backlog of thousands of days (a large import) never runs back to back against the web.
   */
  pace?: Pace;
};

/**
 * One tick's budget. The rest waits for the next tick: accounts are taken
 * least recently run first (`last_run_at`), so every account comes round.
 */
export const ACCOUNTS_PER_TICK = 25;
export const DAYS_PER_TICK = 200;

/** The first retry waits one tick, each further failure twice as long, at most a day. */
const BACKOFF_BASE_MS = 15 * 60_000;
const BACKOFF_MAX_MS = 24 * 60 * 60_000;

export const backoffMs = (failures: number): number =>
  Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1));

export type ProjectionRunResult = {
  accounts: number;
  failed: number;
  questions: number;
  /** Days projected or re-run, over all accounts. */
  days: number;
};

/**
 * The accounts with projection work: TravTrack is their provider (owner rule,
 * 2026-10-25 — an account that switched away is never recomputed), and they
 * hold a dirty day, points the current country reducer has not seen, or
 * country questions still owed — and are not inside a failure's backoff.
 */
async function accountsWithWork(now: Date, limit: number): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT u.id FROM users u
      JOIN user_settings us ON us.user_id = u.id AND us.location_provider = 'travtrack'
      LEFT JOIN travtrack_derivation_state s ON s.user_id = u.id
     WHERE (s.retry_after IS NULL OR s.retry_after <= ${now})
       AND (EXISTS (
              SELECT 1 FROM travtrack_dirty_days d
               WHERE d.user_id = u.id
                 AND (d.done & ${ALL_PROJECTION_BITS}) <> ${ALL_PROJECTION_BITS})
            OR COALESCE(s.country_questions_due, false)
            OR COALESCE(s.inferred_rebuild_due, false)
            OR (COALESCE(s.country_reducer_version, 0) < ${COUNTRY_DAY_REDUCER_VERSION}
                AND EXISTS (SELECT 1 FROM travtrack_points p WHERE p.user_id = u.id)))
     ORDER BY s.last_run_at ASC NULLS FIRST, u.id
     LIMIT ${limit}`;
  return rows.map((r) => r.id);
}

async function recordFailure(userId: string, now: Date): Promise<void> {
  const row = await prisma.travTrackDerivationState.upsert({
    where: { userId },
    create: { userId, failureCount: 1 },
    update: { failureCount: { increment: 1 } },
    select: { failureCount: true },
  });
  await prisma.travTrackDerivationState.update({
    where: { userId },
    data: { retryAfter: new Date(now.getTime() + backoffMs(row.failureCount)) },
  });
}

/** Rebuild everything once after a deletion or zone change; otherwise only what the dirty days touch. */
async function runInferred(
  userId: string,
  countryAt: (lat: number, lon: number) => string | null,
  owedDays: readonly string[]
): Promise<void> {
  const state = await prisma.travTrackDerivationState.findUnique({
    where: { userId },
    select: { inferredRebuildDue: true },
  });
  if (state?.inferredRebuildDue) {
    // Cleared first: a deletion landing during the rebuild sets it again and is not lost.
    await prisma.travTrackDerivationState.update({
      where: { userId },
      data: { inferredRebuildDue: false },
    });
    try {
      await projectInferredCountryDays(userId, countryAt, null);
    } catch (error) {
      await prisma.travTrackDerivationState.update({
        where: { userId },
        data: { inferredRebuildDue: true },
      });
      throw error;
    }
    return;
  }
  if (owedDays.length === 0) return;
  const sorted = [...owedDays].sort();
  await projectInferredCountryDays(userId, countryAt, {
    fromDay: sorted[0],
    toDay: sorted[sorted.length - 1],
  });
}

/** One account: project, then ask what is owed. Throws nothing; answers whether it failed. */
async function runAccount(
  userId: string,
  countryAt: (lat: number, lon: number) => string | null,
  options: ProjectionRunOptions,
  now: Date,
  maxDays: number
): Promise<{ failed: boolean; questions: number; days: number }> {
  try {
    // One day budget shared by the three projections: with the explored map
    // or the months owed too, the country days take only their share, so a
    // long country backlog cannot starve the map (Codex review of L1), and
    // the map leaves the months theirs below.
    const exploredOwed = (await pendingDirtyDays(userId, EXPLORED_BIT, 1)).length > 0;
    const monthsOwed = (await pendingDirtyDays(userId, MONTHS_BIT, 1)).length > 0;
    const sharers = 1 + Number(exploredOwed) + Number(monthsOwed);
    // The place-visit step's days are held back first: it reads today's stops newest first, and
    // a history import (thousands of owed country days) spent the whole budget on the three
    // projections below every tick, so no stop was asked about for days (prod, 24.-26.11.2026).
    // A tiny budget (a test, the last account of a tick) is left to the projections as before.
    const visitReserve = maxDays > VISIT_DAYS_PER_RUN * 2 ? VISIT_DAYS_PER_RUN : 0;
    const shared = maxDays - visitReserve;
    const countryBudget = Math.ceil(shared / sharers);
    // The days this run will project, read before it acknowledges them: the inferred silences
    // touching them are recomputed after it.
    const owed = await pendingDirtyDays(userId, COUNTRY_DAYS_BIT, countryBudget);
    const projected = await projectTravTrackCountryDays(userId, {
      countryAt,
      maxDays: countryBudget,
      pace: options.pace,
    });
    const days = projected.projected + projected.rerun;
    // Silences spent at a known place: a new upload may have closed one, so every run of an
    // account with owed work recomputes them. A failure here never holds the real days back.
    if (projected.status === "done") {
      try {
        await runInferred(
          userId,
          countryAt,
          owed.map((d) => d.day)
        );
      } catch (error) {
        logger.warn({ operation: "travtrack.inferredDays.failed", userId, error });
      }
    }
    if (projected.status === "failed") {
      await recordFailure(userId, now);
      return { failed: true, questions: 0, days };
    }
    // Disabled or switched away: nothing ran, nothing failed.
    if (projected.status !== "done") return { failed: false, questions: 0, days };
    // The explored map's cells (L1): the same days on its own bit, from what
    // is left of the budget — a day either projection works counts once each.
    const exploredBudget = monthsOwed ? Math.ceil((shared - days) / 2) : shared - days;
    const explored =
      exploredBudget > 0
        ? await projectExploredCells(userId, { maxDays: exploredBudget, pace: options.pace })
        : { status: "done" as const, projected: 0, rerun: 0 };
    if (explored.status === "failed") {
      await recordFailure(userId, now);
      return { failed: true, questions: 0, days: days + explored.projected + explored.rerun };
    }
    // The monthly values (L3) after both, so a month reads its days' country
    // rows as just projected; no month starts once the budget is spent.
    const monthsBudget = shared - days - explored.projected - explored.rerun;
    const months =
      monthsBudget > 0
        ? await projectMonths(userId, {
            countryAt,
            cityBudget: options.cityBudget,
            maxDays: monthsBudget,
            pace: options.pace,
          })
        : { status: "done" as const, spentDays: 0 };
    // A month costs every day it owed, acknowledged or not.
    const spent = days + explored.projected + explored.rerun + months.spentDays;
    if (months.status === "failed") {
      await recordFailure(userId, now);
      return { failed: true, questions: 0, days: spent };
    }
    // Place-visit suggestions read from the days' stops (forgejo#316 slice 2),
    // from what is left of the tick's day budget. Its own wait after a provider
    // failure: an outage of the venue lookup must never hold the country days or
    // the map back, so it is not a failure of the account's run.
    let visitDays = 0;
    // At least its reserve: a month costs every day it owed, so the months may overrun theirs.
    const visitsBudget = Math.min(VISIT_DAYS_PER_RUN, Math.max(visitReserve, maxDays - spent));
    if (visitsBudget > 0) {
      try {
        const visits = await (options.visits ?? scheduledVisitSuggestions)(userId, {
          maxDays: visitsBudget,
        });
        visitDays = visits.days;
        if (visits.status === "failed")
          logger.warn({ operation: "travtrack.visits.runFailed", userId });
      } catch (error) {
        logger.warn({
          operation: "travtrack.visits.runFailed",
          userId,
          errorName: error instanceof Error ? error.name : "unknown",
        });
      }
    }
    // Best source per day (bestSource/), from what the tick left: a day whose resolved stream
    // changed is handed back to every projection above for the next tick.
    const sourced = await projectDaySources(userId, {
      maxDays: Math.min(SOURCE_DAYS_PER_RUN, maxDays - spent - visitDays),
      pace: options.pace,
    });
    // Scored days are eligible for the time-at-places rebuild: queue it, minutes not a night away.
    if (sourced.days > 0) scheduleTimeAtPlacesRun(userId);
    if (projected.projected > 0) {
      await prisma.travTrackDerivationState.update({
        where: { userId },
        data: { countryQuestionsDue: true },
      });
    }
    const state = await prisma.travTrackDerivationState.findUnique({
      where: { userId },
      select: { countryQuestionsDue: true },
    });
    let questions = 0;
    if (state?.countryQuestionsDue) {
      const asked = await (options.suggest ?? countrySuggestions)(userId);
      questions = asked.created;
      // Owed until a run finishes with nothing deferred; a stale run asks again.
      const owed = asked.status === "stale" || asked.deferred > 0;
      if (!owed) {
        await prisma.travTrackDerivationState.update({
          where: { userId },
          data: { countryQuestionsDue: false },
        });
      }
    }
    await prisma.travTrackDerivationState.update({
      where: { userId },
      data: { failureCount: 0, retryAfter: null },
    });
    return { failed: false, questions, days: spent + visitDays + sourced.days };
  } catch (error) {
    logger.warn({
      operation: "travtrack_projections_account_failed",
      userId,
      // The name only: a message could carry a query's values.
      errorName: error instanceof Error ? error.name : "unknown",
    });
    try {
      await recordFailure(userId, now);
    } catch (recordError) {
      logger.error({
        operation: "travtrack_projections_failure_unrecorded",
        userId,
        errorName: recordError instanceof Error ? recordError.name : "unknown",
      });
    }
    return { failed: true, questions: 0, days: 0 };
  }
}

export async function runTravTrackProjections(
  options: ProjectionRunOptions = {}
): Promise<ProjectionRunResult> {
  const result: ProjectionRunResult = { accounts: 0, failed: 0, questions: 0, days: 0 };
  if (!(await travTrackInstanceOn())) return result;
  // The explored map's zone raster for accounts that never had one (L1): a
  // bounded slice per tick, never inside a map request.
  await buildPendingZoneRasters().catch((error: unknown) =>
    logger.warn({
      operation: "travtrack_zone_raster_build_failed",
      errorName: error instanceof Error ? error.name : "unknown",
    })
  );
  const now = options.now ?? new Date();
  const accounts = await accountsWithWork(now, options.maxAccounts ?? ACCOUNTS_PER_TICK);
  if (accounts.length === 0) return result;
  // Loaded once per run: the boundary index is several megabytes.
  const countryAt = options.countryAt ?? (await getCountryResolver()).countryAt;
  const dayBudget = options.maxDays ?? DAYS_PER_TICK;
  // One city budget for the whole tick: at 4 requests a minute it bounds the tick's length.
  const tickOptions = {
    ...options,
    cityBudget: options.cityBudget ?? { left: CITY_LOOKUPS_PER_TICK },
  };
  for (const userId of accounts) {
    const left = Math.min(PROJECTION_DAYS_PER_RUN, dayBudget - result.days);
    if (left <= 0) break;
    result.accounts += 1;
    // One account's failure is one account's: the next is still projected.
    const outcome = await runAccount(userId, countryAt, tickOptions, now, left);
    if (outcome.failed) result.failed += 1;
    result.questions += outcome.questions;
    result.days += outcome.days;
  }
  return result;
}

export function startTravTrackProjectionScheduler(): void {
  if (schedulerTask) return;
  schedulerTask = cron.schedule(
    CRON_EXPRESSION,
    () => {
      if (running) return;
      running = true;
      void runTravTrackProjections({ pace: adaptivePacer() })
        .then((result) => {
          if (result.accounts > 0)
            logger.info({ operation: "travtrack_projections_done", ...result });
        })
        .catch((error: unknown) =>
          logger.warn({
            operation: "travtrack_projections_failed",
            errorName: error instanceof Error ? error.name : "unknown",
          })
        )
        .finally(() => {
          running = false;
        });
    },
    { timezone: schedulerZone("travTrackProjections") }
  );
  logger.info({ operation: "travtrack_projections_scheduler_started", cron: CRON_EXPRESSION });
}

export function stopTravTrackProjectionScheduler(): void {
  schedulerTask?.stop();
  schedulerTask = null;
}
