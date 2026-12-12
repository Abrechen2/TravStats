/**
 * Zone completion (spec 2026-12-11-zone-completeness, job 2): shortly after boot and then nightly,
 * in the heavy slot — resumes an interrupted apply or undo and opens a new dry run (an inbox card)
 * for an account with stragglers. It never writes an entry without the account's confirmation.
 */
import cron from "node-cron";
import type { ScheduledTask } from "node-cron";

import { runHeavyJob } from "../services/jobs/heavySlot";
import { runZoneCompletionSweep } from "../services/zoneCompletion/sweep";
import { schedulerZone } from "../shared/time/schedulerZone";
import logger from "../utils/logger";

const CRON_EXPRESSION = "40 4 * * *";
const BOOT_DELAY_MS = 5 * 60 * 1000;

let schedulerTask: ScheduledTask | null = null;
let bootTimer: NodeJS.Timeout | null = null;

async function runLogged(): Promise<void> {
  try {
    await runHeavyJob("zoneCompletion", () => runZoneCompletionSweep());
  } catch (error) {
    logger.warn({ operation: "zoneCompletion.runFailed", error }, "zone completion sweep failed");
  }
}

export function startZoneCompletionScheduler(): void {
  if (schedulerTask) return;
  bootTimer = setTimeout(() => void runLogged(), BOOT_DELAY_MS);
  bootTimer.unref?.();
  schedulerTask = cron.schedule(CRON_EXPRESSION, () => void runLogged(), {
    timezone: schedulerZone("zoneCompletion"),
  });
  logger.info({ operation: "zoneCompletion.schedulerStarted", cron: CRON_EXPRESSION });
}

export function stopZoneCompletionScheduler(): void {
  if (bootTimer) clearTimeout(bootTimer);
  bootTimer = null;
  schedulerTask?.stop();
  schedulerTask = null;
}
