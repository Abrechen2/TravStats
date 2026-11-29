/**
 * Time at places, nightly (spec 2026-11-29-time-at-places): rebuilds the
 * sessions and day totals of every account's dirty days and of accounts whose
 * inputs or rule version changed.
 *
 * 04:40: after the 04:25 TravTrack trip sweep, in the heavy-job slot.
 */

import cron from "node-cron";
import type { ScheduledTask } from "node-cron";

import { runHeavyJob } from "../services/jobs/heavySlot";
import { rebuildAllTimeAtPlaces } from "../services/timeAtPlaces/rebuild";
import { queueStartupBackfill } from "../services/timeAtPlaces/backgroundRuns";
import logger from "../utils/logger";
import { schedulerZone } from "../shared/time/schedulerZone";

const CRON_EXPRESSION = "40 4 * * *";

let schedulerTask: ScheduledTask | null = null;

export async function runTimeAtPlacesRebuild(): Promise<void> {
  try {
    const result = await rebuildAllTimeAtPlaces();
    logger.info({ operation: "time_at_places_done", ...result });
  } catch (error) {
    // The next run starts where this one stopped; reads show the stale rows with their freshness.
    logger.warn({ operation: "time_at_places_failed", error });
  }
}

export function startTimeAtPlacesScheduler(): void {
  // Once per process: whatever is owed (first build, a rule version bump) is built before anyone looks.
  queueStartupBackfill();
  if (schedulerTask) return;
  schedulerTask = cron.schedule(
    CRON_EXPRESSION,
    () => {
      void runHeavyJob("timeAtPlaces", () => runTimeAtPlacesRebuild());
    },
    { timezone: schedulerZone("timeAtPlaces") }
  );
  logger.info({ operation: "time_at_places_scheduler_started", cron: CRON_EXPRESSION });
}

export function stopTimeAtPlacesScheduler(): void {
  schedulerTask?.stop();
  schedulerTask = null;
}
