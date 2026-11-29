/**
 * Nightly, and once at start: close pending place suggestions that an entry of their trip already
 * holds (a stay, a stop, a visit). The scans check at creation time, but a suggestion stored
 * before a rule widened (prod 2026-11-29: "Kockelscheuer" on a trip whose campsite stay held it)
 * is only ever re-judged by a write or a scan — this sweeps the rest. Closed as `covered`, never
 * deleted, and undoable.
 */
import cron from "node-cron";
import type { ScheduledTask } from "node-cron";
import logger from "../utils/logger";
import { schedulerZone } from "../shared/time/schedulerZone";
import { runHeavyJob } from "../services/jobs/heavySlot";
import { reconcileAllAccounts } from "../services/suggestions/reconcile";

const CRON_EXPRESSION = "50 4 * * *";

let schedulerTask: ScheduledTask | null = null;

async function pass(): Promise<void> {
  try {
    const done = await runHeavyJob("suggestionReconcile", () => reconcileAllAccounts());
    if (done.ran)
      logger.info(
        { operation: "suggestion_reconcile_done", ...done.value },
        "Suggestion reconcile"
      );
  } catch (error) {
    logger.warn({ operation: "suggestion_reconcile_error", error }, "Suggestion reconcile failed");
  }
}

export function startSuggestionReconcileScheduler(): void {
  if (schedulerTask) return;
  schedulerTask = cron.schedule(CRON_EXPRESSION, pass, {
    timezone: schedulerZone("suggestionReconcile"),
  });
  void pass();
}

export function stopSuggestionReconcileScheduler(): void {
  schedulerTask?.stop();
  schedulerTask = null;
}
