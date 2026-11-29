/**
 * Time at places, upfront (owner, 2026-11-29: nothing waits for a button). The figures are built
 * before the owner looks:
 *
 *  - Startup backfill (`runTimeAtPlacesBackfill`): shortly after boot every account with work owed —
 *    never built, a rule version bump, changed inputs, dirty days — is rebuilt in the heavy-job slot.
 *    The work list lives in the database (dirty-day bits, `TimeAtPlaceState.ruleVersion`), so a restart
 *    resumes instead of starting over, and an account at the current rule version with nothing
 *    pending costs one cheap query.
 *  - Incremental runs (`scheduleTimeAtPlacesRun`): after a point upload, a best-source projection or
 *    a changed input (fixed place, home circle), the account is rebuilt at most `RUN_DELAY_MS` later.
 *    Triggers inside that window share the run (the Companion uploads every minute while moving, so a
 *    trailing debounce would never fire); one arriving while a run goes earns exactly one more.
 *
 * In-process only, like the heavy slot: one TravStats process per database.
 */
import logger from "../../utils/logger";
import { travTrackInstanceOn } from "../travtrack/availability";
import { runHeavyJob } from "../jobs/heavySlot";
import { yieldToRequests } from "../jobs/yieldToRequests";
import { accountsWithDays, countPendingDays, DAYS_PER_RUN, rebuildTimeAtPlaces } from "./rebuild";

export const RUN_DELAY_MS = 3 * 60_000;
/** Passes of `DAYS_PER_RUN` days one account may take in one go; the backlog of a decade is ~35. */
export const MAX_PASSES = 100;

type Rebuilder = (userId: string, opts?: { maxDays?: number }) => Promise<{ days: number }>;
let rebuilder: Rebuilder = (userId, opts) => rebuildTimeAtPlaces(userId, opts);
let delayMs = RUN_DELAY_MS;

const timers = new Map<string, NodeJS.Timeout>();
const running = new Set<string>();
const owedAgain = new Set<string>();
const failures = new Map<string, number>();
/** A failed run is tried again this many times, each a little later than the last. */
export const MAX_RETRIES = 3;

/** Test seam: replace the rebuild (and the delay) and forget every pending run. */
export function setTimeAtPlacesRebuilder(next: Rebuilder | null, delay = RUN_DELAY_MS): void {
  rebuilder = next ?? ((userId, opts) => rebuildTimeAtPlaces(userId, opts));
  delayMs = delay;
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  running.clear();
  owedAgain.clear();
  failures.clear();
}

/** Rebuilds one account until nothing eligible is left (days waiting for their best-source score stay). */
export async function drainAccount(userId: string): Promise<number> {
  let total = 0;
  let budget = MAX_PASSES;
  for (let pass = 0; pass < budget; pass++) {
    const { days } = await rebuilder(userId, { maxDays: DAYS_PER_RUN });
    total += days;
    if (days === 0) break;
    // Days that cannot be built (an unreadable one stays pending) must not be re-read for ever
    // while the heavy slot is held: after the first pass the budget is what is still owed.
    if (pass === 0) {
      budget = Math.min(MAX_PASSES, 1 + Math.ceil((await countPendingDays(userId)) / DAYS_PER_RUN));
    }
  }
  return total;
}

async function runFor(userId: string): Promise<void> {
  timers.delete(userId);
  if (running.has(userId)) {
    owedAgain.add(userId);
    return;
  }
  running.add(userId);
  try {
    const outcome = await runHeavyJob(`timeAtPlaces:${userId}`, () => drainAccount(userId));
    if (!outcome.ran) owedAgain.add(userId);
    failures.delete(userId);
  } catch (error) {
    const attempt = (failures.get(userId) ?? 0) + 1;
    failures.set(userId, attempt);
    logger.warn({
      operation: "time_at_places_background_failed",
      userId,
      attempt,
      errorName: error instanceof Error ? error.name : "unknown",
    });
    // A transient failure must not leave the figures stale until tonight.
    if (attempt <= MAX_RETRIES) scheduleTimeAtPlacesRun(userId, delayMs * attempt);
    else failures.delete(userId);
  } finally {
    running.delete(userId);
    if (owedAgain.delete(userId)) scheduleTimeAtPlacesRun(userId);
  }
}

/** Called after points, best-source scores or inputs changed; never throws, never delays the caller. */
export function scheduleTimeAtPlacesRun(userId: string, after = delayMs): void {
  if (timers.has(userId)) return;
  if (running.has(userId)) {
    owedAgain.add(userId);
    return;
  }
  const timer = setTimeout(() => void runFor(userId), after);
  timer.unref?.();
  timers.set(userId, timer);
}

/** Every account with TravTrack days, one after another; one account's failure never stops the others. */
export async function runTimeAtPlacesBackfill(): Promise<{ accounts: number; failed: number }> {
  if (!(await travTrackInstanceOn())) return { accounts: 0, failed: 0 };
  const users = await accountsWithDays();
  let failed = 0;
  for (const [i, userId] of users.entries()) {
    if (i > 0) await yieldToRequests();
    try {
      await drainAccount(userId);
    } catch (error) {
      failed++;
      logger.warn({
        operation: "time_at_places_account_failed",
        userId,
        errorName: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  return { accounts: users.length, failed };
}

/** Set by the scheduler once per process: a second `start` does not enqueue a second backfill. */
let startupQueued = false;
export const STARTUP_DELAY_MS = 60_000;

export function queueStartupBackfill(delay = STARTUP_DELAY_MS): void {
  if (startupQueued) return;
  startupQueued = true;
  const timer = setTimeout(() => {
    void runHeavyJob("timeAtPlaces", () => runTimeAtPlacesBackfill())
      .then((o) => {
        if (o.ran) logger.info({ operation: "time_at_places_startup_backfill", ...o.value });
      })
      .catch((error: unknown) =>
        logger.warn({ operation: "time_at_places_startup_backfill_failed", error })
      );
  }, delay);
  timer.unref?.();
}

/** Test seam. */
export function resetStartupForTests(): void {
  startupQueued = false;
}
