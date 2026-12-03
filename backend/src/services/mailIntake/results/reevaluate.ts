/**
 * After a deploy that changed how a mail is read or matched, the OPEN results still carry the
 * old reading (a ferry as a cruise, an update against a stay a year away). This evaluates them
 * again at boot; a resolved result is the user's decision and is never reopened
 * (`evaluateMessage`). A ferry sender's mail whose stored reading is not a ferry is also read
 * again from its kept original; everything else only re-matches (no parser run).
 */
import { prisma } from "../../../db";
import logger from "../../../utils/logger";
import { explicitTargetOf } from "../prefilter";
import { evaluateMessage } from "./evaluate";
import { errorForLog } from "../../../utils/logging/errorForLog";

const CAP = 300;

export async function reevaluateOpenResults(): Promise<number> {
  const rows = await prisma.mailImportResult.findMany({
    where: {
      resolution: null,
      messageId: { not: null },
      state: { in: ["new", "ambiguous", "update", "cancellation", "documentMissing"] },
    },
    select: {
      userId: true,
      messageId: true,
      kind: true,
      message: { select: { fromAddress: true } },
    },
    orderBy: { evaluatedAt: "asc" },
    take: CAP,
  });
  let done = 0;
  for (const row of rows) {
    try {
      const reparse =
        explicitTargetOf(row.message?.fromAddress ?? null) === "ferry" && row.kind !== "ferry";
      await evaluateMessage(row.userId, row.messageId!, { reparse });
      done += 1;
    } catch (error) {
      logger.warn({ operation: "mail_import_reevaluate_failed", err: errorForLog(error) });
    }
  }
  return done;
}
