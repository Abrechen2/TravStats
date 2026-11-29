/**
 * Stop detection and stay/visit suggestions in the background (owner, 2026-11-29): a stop must
 * become a suggestion — or a chain branch's visit — without the owner opening the day.
 *
 *  - After each point upload the account's visit projection runs once, at most
 *    `VISIT_UPLOAD_DELAY_MS` later. Uploads inside that window share the run (the Companion sends
 *    every minute while moving, so a trailing debounce would never fire); one arriving while a run
 *    is going earns exactly one more run after it.
 *  - Nightly, in the heavy-job slot, every TravTrack account with a day still owed is caught up
 *    over the whole horizon (`runNightlyVisits`), so a day the 15-minute tick's budget did not
 *    reach is never left for the next visit to the page.
 *
 * Both call the one projection the 15-minute tick uses (`scheduledVisitSuggestions`): the same
 * permission, the same per-day backoff after a failed lookup, the same idempotent writes.
 * In-process only, like the heavy slot: one TravStats process per database.
 */
import { prisma } from "../../../db";
import logger from "../../../utils/logger";
import { travTrackInstanceOn } from "../availability";
import { VISITS_BIT } from "../dirtyDays";
import { yieldToRequests } from "../../jobs/yieldToRequests";
import { scheduledVisitSuggestions, VISIT_DAYS_PER_RUN, VISIT_HORIZON_DAYS } from "./project";

export const VISIT_UPLOAD_DELAY_MS = 2 * 60_000;
/** The nightly catch-up reads each owed day of the horizon once. */
export const NIGHTLY_VISIT_DAYS = VISIT_HORIZON_DAYS + 1;

type Runner = (userId: string, maxDays: number) => Promise<unknown>;
const defaultRunner: Runner = (userId, maxDays) => scheduledVisitSuggestions(userId, { maxDays });
let runner: Runner = defaultRunner;
let uploadDelayMs = VISIT_UPLOAD_DELAY_MS;

const timers = new Map<string, NodeJS.Timeout>();
const running = new Set<string>();
const owedAgain = new Set<string>();

/** Test seam: replace the projection (and the upload delay) and forget every pending run. */
export function setVisitRunner(next: Runner | null, delayMs = VISIT_UPLOAD_DELAY_MS): void {
  runner = next ?? defaultRunner;
  uploadDelayMs = delayMs;
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  running.clear();
  owedAgain.clear();
}

async function runFor(userId: string): Promise<void> {
  timers.delete(userId);
  if (running.has(userId)) {
    owedAgain.add(userId);
    return;
  }
  running.add(userId);
  try {
    await runner(userId, VISIT_DAYS_PER_RUN);
  } catch (error) {
    logger.warn({
      operation: "travtrack.visits.uploadRunFailed",
      userId,
      errorName: error instanceof Error ? error.name : "unknown",
    });
  } finally {
    running.delete(userId);
    if (owedAgain.delete(userId)) scheduleVisitRunAfterUpload(userId);
  }
}

/** Called after an upload stored points; never throws, never delays the upload's answer. */
export function scheduleVisitRunAfterUpload(userId: string): void {
  if (timers.has(userId)) return;
  if (running.has(userId)) {
    owedAgain.add(userId);
    return;
  }
  const timer = setTimeout(() => void runFor(userId), uploadDelayMs);
  timer.unref?.();
  timers.set(userId, timer);
}

/** The nightly catch-up: every TravTrack account with an owed visit day, one after another. */
export async function runNightlyVisits(): Promise<{ accounts: number; failed: number }> {
  if (!(await travTrackInstanceOn())) return { accounts: 0, failed: 0 };
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT u.id FROM users u
      JOIN user_settings us ON us.user_id = u.id AND us.location_provider = 'travtrack'
     WHERE EXISTS (SELECT 1 FROM travtrack_dirty_days d
                    WHERE d.user_id = u.id AND (d.done & ${VISITS_BIT}) = 0)
     ORDER BY u.id`;
  let failed = 0;
  for (const [i, { id }] of rows.entries()) {
    if (i > 0) await yieldToRequests();
    if (running.has(id)) continue;
    running.add(id);
    try {
      await runner(id, NIGHTLY_VISIT_DAYS);
    } catch (error) {
      failed++;
      logger.warn({
        operation: "travtrack.visits.nightlyFailed",
        userId: id,
        errorName: error instanceof Error ? error.name : "unknown",
      });
    } finally {
      running.delete(id);
      // An upload that arrived during the night's run still earns its own run.
      if (owedAgain.delete(id)) scheduleVisitRunAfterUpload(id);
    }
  }
  return { accounts: rows.length, failed };
}
