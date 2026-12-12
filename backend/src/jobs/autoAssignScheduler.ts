/**
 * Nightly: link new trip-less entries that lie inside exactly one trip and plausibly belong to it
 * (`services/tripSuggestions/autoAssign.ts`). Only entries of the last 30 days — the older stock
 * is linked by the confirmed one-time job, never by this sweep. Heavy slot, like every nightly.
 */
import cron from "node-cron";
import type { ScheduledTask } from "node-cron";
import { prisma } from "../db";
import logger from "../utils/logger";
import { schedulerZone } from "../shared/time/schedulerZone";
import { runHeavyJob } from "../services/jobs/heavySlot";
import { autoAssignRecent } from "../services/tripSuggestions/autoAssign";

const CRON_EXPRESSION = "20 5 * * *";
let schedulerTask: ScheduledTask | null = null;

async function sweep(): Promise<{ linked: number }> {
  const users = await prisma.trip.findMany({ distinct: ["userId"], select: { userId: true } });
  let linked = 0;
  for (const { userId } of users) {
    try {
      linked += (await autoAssignRecent(userId)).linked;
    } catch (error) {
      logger.warn({ operation: "auto_assign_error", userId, error }, "Auto-assign failed");
    }
  }
  return { linked };
}

async function pass(): Promise<void> {
  try {
    const done = await runHeavyJob("autoAssign", sweep);
    if (done.ran) logger.info({ operation: "auto_assign_done", ...done.value }, "Auto-assign");
  } catch (error) {
    logger.warn({ operation: "auto_assign_error", error }, "Auto-assign sweep failed");
  }
}

export function startAutoAssignScheduler(): void {
  if (schedulerTask) return;
  schedulerTask = cron.schedule(CRON_EXPRESSION, pass, {
    timezone: schedulerZone("autoAssign"),
  });
}

export function stopAutoAssignScheduler(): void {
  schedulerTask?.stop();
  schedulerTask = null;
}
