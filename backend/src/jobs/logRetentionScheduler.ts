/**
 * Log Retention Scheduler
 *
 * Runs `enforceLogRetention` (and the route-file prune) daily and once at start, so the retention the
 * admin page promises is actually kept — it used to run only when someone
 * pressed "clean up" (audit 2026-09-26: 69 files back five months under a
 * seven-day setting on the beta).
 *
 * 03:45 UTC: after the 03:20 place-address backfill, before the 04:10
 * data-quality sweep (the slot table is in dataQualitySweepScheduler.ts), and
 * well clear of midnight, when the daily rotation writes the files this sweep
 * judges. Both containers run `TZ=UTC`.
 */

import cron from "node-cron";
import type { ScheduledTask } from "node-cron";

import { enforceLogRetention } from "../services/logRetention";
import { pruneRouteStores } from "../services/routing/routeStore";
import { prisma } from "../db";
import logger from "../utils/logger";
import { schedulerZone } from "../shared/time/schedulerZone";
import { enforcePreUpgradeDumpRetention } from "../services/backup/preUpgradeDumpRetention";
import { BACKUP_BASE_DIR } from "../services/backup/backupConfig";
import { getCurrentVersion } from "../utils/upgradeBackup";
import { runHeavyJob } from "../services/jobs/heavySlot";

const CRON_EXPRESSION = "45 3 * * *";

let schedulerTask: ScheduledTask | null = null;

export async function runLogRetention(): Promise<void> {
  try {
    await enforceLogRetention();
  } catch (error) {
    // Retried by the next run; it must not take the process down.
    logger.warn({ operation: "log_retention_failed", error });
  }
  // Durable route geometry had no sweep of its own and grew forever; it is
  // storage hygiene on the same night. Logs each domain's failure itself.
  await pruneRouteStores();
  // Disk hygiene on the same night: old rc/beta pre-upgrade dumps (they once
  // filled the RC's disk). Best effort, logs its own failure.
  try {
    await enforcePreUpgradeDumpRetention(prisma, BACKUP_BASE_DIR, getCurrentVersion());
  } catch (error) {
    logger.warn({ operation: "pre_upgrade_dump_retention_failed", error });
  }
}

export function startLogRetentionScheduler(): void {
  if (schedulerTask) return;
  schedulerTask = cron.schedule(
    CRON_EXPRESSION,
    () => {
      void runHeavyJob("logRetention", () => runLogRetention());
    },
    { timezone: schedulerZone("logRetention") }
  );
  void runLogRetention();
  logger.info({ operation: "log_retention_scheduler_started", cron: CRON_EXPRESSION });
}

export function stopLogRetentionScheduler(): void {
  schedulerTask?.stop();
  schedulerTask = null;
}
