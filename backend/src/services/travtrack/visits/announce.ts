import { prisma } from "../../../db";
import { systemLogger } from "../../../utils/logger";
import { notifyVisitFinding } from "../../notifications/dispatcher";
import { staySuggestionsEnabled } from "../../settings/suggestionSwitches";

/**
 * Tells the account's phones about a visit finding that was just created and still waits for an
 * answer (a finding the rules auto-accepted, or one whose inbox is switched off, is no question).
 * The push dispatcher never throws and drops a day older than two (a backfill), so a caller may
 * `await` this inside a scan.
 */
export async function announceVisitFinding(userId: string, fingerprint: string): Promise<void> {
  try {
    const stay = await prisma.dawarichStay.findUnique({
      where: { userId_fingerprint: { userId, fingerprint } },
      select: { id: true, name: true, endAt: true, status: true },
    });
    if (!stay || stay.status !== "pending") return;
    if (!(await staySuggestionsEnabled(userId))) return;
    await notifyVisitFinding(userId, { stayId: stay.id, name: stay.name ?? "", endAt: stay.endAt });
  } catch (err) {
    // A failed hint must never fail the scan that found the visit.
    systemLogger.warn({
      operation: "push_dispatch",
      message: `visit.finding lookup failed: ${(err as Error)?.message ?? err}`,
    });
  }
}
