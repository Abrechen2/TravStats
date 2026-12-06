/**
 * Whole-history re-cut to the travel-local day (ADR 0004; `services/travtrack/travelDay/wholeHistory.ts`).
 * Shortly after boot, then every 15 minutes while any account still owes it, in the heavy slot.
 * The state lives in `travel_day_recuts`, so a restart resumes; once every row is `done` a run
 * costs one count query.
 */
import cron from "node-cron";
import type { ScheduledTask } from "node-cron";

import { runHeavyJob } from "../services/jobs/heavySlot";
import { runWholeHistoryRecut } from "../services/travtrack/travelDay/wholeHistory";
import { schedulerZone } from "../shared/time/schedulerZone";
import logger from "../utils/logger";

const CRON_EXPRESSION = "*/15 * * * *";
const BOOT_DELAY_MS = 2 * 60 * 1000;

let schedulerTask: ScheduledTask | null = null;
let bootTimer: NodeJS.Timeout | null = null;

async function runLogged(): Promise<void> {
  try {
    await runHeavyJob("travelDayRecut", () => runWholeHistoryRecut());
  } catch (error) {
    logger.warn({ operation: "travelDayRecut.runFailed", error }, "whole-history re-cut failed");
  }
}

export function startTravelDayRecutScheduler(): void {
  if (schedulerTask) return;
  bootTimer = setTimeout(() => void runLogged(), BOOT_DELAY_MS);
  bootTimer.unref?.();
  schedulerTask = cron.schedule(CRON_EXPRESSION, () => void runLogged(), {
    timezone: schedulerZone("travelDayRecut"),
  });
  logger.info({ operation: "travelDayRecut.schedulerStarted", cron: CRON_EXPRESSION });
}

export function stopTravelDayRecutScheduler(): void {
  if (bootTimer) clearTimeout(bootTimer);
  bootTimer = null;
  schedulerTask?.stop();
  schedulerTask = null;
}
