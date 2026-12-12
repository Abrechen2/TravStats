import { prisma } from "../../db";
import logger from "../../utils/logger";
import { applyRun, undoRun } from "./apply";
import { createDryRun } from "./dryRun";

/**
 * The recurring zone-completion check, run in the heavy slot by its scheduler:
 *
 * 1. resume what a restart interrupted — a confirmed or half-applied run, a half-done undo;
 * 2. per account, look for stragglers. It only ever creates a NEW dry run (a card to confirm);
 *    it never writes an entry on its own.
 */
export async function runZoneCompletionSweep(): Promise<{ resumed: number; created: number }> {
  let resumed = 0;
  const busy = await prisma.zoneCompletionRun.findMany({
    where: { status: { in: ["confirmed", "applying", "undoing"] } },
    select: { id: true, status: true },
    orderBy: { createdAt: "asc" },
  });
  for (const run of busy) {
    const ok = run.status === "undoing" ? await undoRun(run.id) : await applyRun(run.id);
    if (ok) resumed += 1;
  }

  let created = 0;
  const users = await prisma.user.findMany({ select: { id: true }, orderBy: { id: "asc" } });
  for (const user of users) {
    try {
      const outcome = await createDryRun(user.id, { stragglersOnly: true });
      if (outcome.kind === "created") created += 1;
    } catch (error) {
      // One account's failure must not stop the others; the next sweep tries it again.
      logger.warn({ operation: "zoneCompletion.dryRunFailed", userId: user.id, error });
    }
  }
  logger.info({ operation: "zoneCompletion.sweepDone", resumed, created });
  return { resumed, created };
}
