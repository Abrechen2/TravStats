/**
 * TravTrack stop and visit suggestions, nightly at 03:50 UTC in the heavy-job slot
 * (`services/travtrack/visits/backgroundRuns.ts`): the catch-up behind the 15-minute tick and the
 * upload-triggered run, so a stop is never only computed when its day is opened.
 */
import cron from "node-cron";
import type { ScheduledTask } from "node-cron";
import logger from "../utils/logger";
import { runHeavyJob } from "../services/jobs/heavySlot";
import { runNightlyVisits } from "../services/travtrack/visits/backgroundRuns";
import { schedulerZone } from "../shared/time/schedulerZone";

const CRON_EXPRESSION = "50 3 * * *";

let schedulerTask: ScheduledTask | null = null;

export function startTravTrackVisitsNightlyScheduler(): void {
  if (schedulerTask) return;
  schedulerTask = cron.schedule(
    CRON_EXPRESSION,
    () => {
      runHeavyJob("travTrackVisitsNightly", () => runNightlyVisits())
        .then((outcome) => {
          if (outcome.ran) logger.info({ operation: "travtrack.visits.nightly", ...outcome.value });
        })
        .catch((error: unknown) => {
          logger.error({ operation: "travtrack.visits.nightlyRunFailed", error });
        });
    },
    { timezone: schedulerZone("travTrackVisitsNightly") }
  );
  logger.info({ operation: "travtrack.visits.nightlyStarted", cron: CRON_EXPRESSION });
}

export function stopTravTrackVisitsNightlyScheduler(): void {
  schedulerTask?.stop();
  schedulerTask = null;
}
