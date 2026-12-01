/**
 * Mail intake scheduler (forgejo#313): every 5 minutes it reads each enabled
 * mailbox, and keeps an IDLE connection open for up to ten of them so new mail
 * is picked up in seconds (see services/mailIntake/idleWatchers.ts). Both cron
 * and IDLE reach the same `runSource`, which refuses to overlap itself.
 */
import cron from "node-cron";
import type { ScheduledTask } from "node-cron";

import { prisma } from "../db";
import { POLL_CRON } from "../services/mailIntake/constants";
import { ensureWatchers, stopWatchers } from "../services/mailIntake/idleWatchers";
import { runSource } from "../services/mailIntake/runSource";
import { recoverScans, SCAN_LEASE_MS } from "../services/mailIntake/mailboxScan";
import { reclassifyPending } from "../services/mailIntake/reclassify";
import { reevaluateOpenResults } from "../services/mailIntake/results/reevaluate";
import logger from "../utils/logger";
import { schedulerZone } from "../shared/time/schedulerZone";

let task: ScheduledTask | null = null;
let bootTimer: NodeJS.Timeout | null = null;

export async function runMailIntakePoll(): Promise<void> {
  try {
    const sources = await prisma.mailIntakeSource.findMany({
      where: { enabled: true },
      select: { id: true },
      orderBy: { lastRunAt: { sort: "asc", nulls: "first" } },
    });
    for (const { id } of sources) await runSource(id);
    await ensureWatchers();
  } catch (error) {
    logger.warn({ operation: "mail_intake_poll_failed", err: error });
  }
  await recoverInterruptedScans();
}

/** Resumes mailbox scans no process holds any more (a restart, a crash). */
async function recoverInterruptedScans(): Promise<void> {
  try {
    await recoverScans();
  } catch (error) {
    logger.warn({ operation: "mail_intake_scan_recovery_failed", err: error });
  }
}

/**
 * After boot: re-judge stored proposals with the current classifier (once per version), re-evaluate the
 * open import results, then
 * resume interrupted scans. Waits out the scan lease first, so a scan whose heartbeat the
 * previous process wrote seconds before it died counts as orphaned.
 */
async function afterBoot(): Promise<void> {
  try {
    await reclassifyPending();
  } catch (error) {
    logger.warn({ operation: "mail_intake_reclassify_failed", err: error });
  }
  try {
    await reevaluateOpenResults();
  } catch (error) {
    logger.warn({ operation: "mail_intake_reevaluate_failed", err: error });
  }
  await recoverInterruptedScans();
}

export function startMailIntakeScheduler(): void {
  if (task) return;
  task = cron.schedule(POLL_CRON, () => void runMailIntakePoll(), {
    timezone: schedulerZone("mailIntake"),
  });
  bootTimer = setTimeout(() => void afterBoot(), SCAN_LEASE_MS + 5_000);
  bootTimer.unref();
}

export function stopMailIntakeScheduler(): void {
  task?.stop();
  task = null;
  if (bootTimer) clearTimeout(bootTimer);
  bootTimer = null;
  stopWatchers();
}
