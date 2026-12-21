import { prisma } from "../../db";
import { AppError } from "../../middleware/errorHandler";
import { resolveDuplicate } from "./duplicateNotice";
import { twinStates } from "./twinState";

export interface BulkTwinResult {
  /** Merged now. */
  linked: number;
  /** Identical, but the reader holds the smaller key: the other side links. */
  waitingForPeer: number;
  /** Identical, but refused (changed since, key taken, already answered …). */
  skipped: number;
}

/**
 * "Merge all identical" (forgejo#453): every open twin notice of the caller whose own entry and
 * incoming entry are the same (`twinStates`, one rule with the inbox flag) is answered `link`
 * through `resolveDuplicate` — the only write path, so each merge keeps its own checks and its own
 * transaction. A notice it refuses is counted, never fatal to the rest.
 */
export async function linkIdenticalTwins(userId: string): Promise<BulkTwinResult> {
  const open = await prisma.shareNotice.findMany({
    where: {
      userId,
      kind: "created",
      undoneAt: null,
      after: { path: ["possibleDuplicate", "twin"], equals: true },
    },
    select: {
      id: true,
      kind: true,
      entityType: true,
      entityKey: true,
      undoneAt: true,
      after: true,
    },
    orderBy: { createdAt: "asc" },
  });
  const states = await twinStates(prisma, userId, open);
  const result: BulkTwinResult = { linked: 0, waitingForPeer: 0, skipped: 0 };
  for (const n of open) {
    const state = states.get(n.id);
    if (!state?.identical) continue;
    if (state.waitingForPeer) {
      result.waitingForPeer += 1;
      continue;
    }
    try {
      await resolveDuplicate(userId, n.id, "link");
      result.linked += 1;
    } catch (err) {
      if (!(err instanceof AppError) || (err.statusCode ?? 500) >= 500) throw err;
      result.skipped += 1;
    }
  }
  return result;
}
