/**
 * Privacy retention (services/retention/privacyRetention.ts): settled per-mail rows of the mail
 * intake, old suggestion-plugin calls and orphaned import results. Daily at 03:52 UTC, in the
 * quiet maintenance hour beside the other retention jobs (slot table in
 * dataQualitySweepScheduler.ts), and once at start.
 */

import cron from "node-cron";
import type { ScheduledTask } from "node-cron";

import { runPrivacyRetention } from "../services/retention/privacyRetention";
import logger from "../utils/logger";
import { schedulerZone } from "../shared/time/schedulerZone";
import { runHeavyJob } from "../services/jobs/heavySlot";

const CRON_EXPRESSION = "52 3 * * *";

let schedulerTask: ScheduledTask | null = null;

export async function runPrivacyRetentionJob(): Promise<void> {
  try {
    const result = await runPrivacyRetention();
    logger.info({ operation: "privacy_retention_done", ...result });
  } catch (error) {
    // Retried by the next run; until then the rows are only older than promised.
    logger.warn({ operation: "privacy_retention_failed", error });
  }
}

export function startPrivacyRetentionScheduler(): void {
  if (schedulerTask) return;
  schedulerTask = cron.schedule(
    CRON_EXPRESSION,
    () => {
      void runHeavyJob("privacyRetention", () => runPrivacyRetentionJob());
    },
    { timezone: schedulerZone("privacyRetention") }
  );
  void runHeavyJob("privacyRetention", () => runPrivacyRetentionJob());
  logger.info({ operation: "privacy_retention_scheduler_started", cron: CRON_EXPRESSION });
}

export function stopPrivacyRetentionScheduler(): void {
  schedulerTask?.stop();
  schedulerTask = null;
}
