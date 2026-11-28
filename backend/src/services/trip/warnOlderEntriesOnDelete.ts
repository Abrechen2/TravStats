import type { DbTransaction } from "../../db";
import logger from "../../utils/logger";

/**
 * The entry tables a trip delete takes with it (schema cascade). Journeys, stays and visits are
 * not among them: their trip link is set null and they survive.
 */
const CASCADED = ["stops", "routes", "expenses", "journal", "photos"] as const;
type Cascaded = (typeof CASCADED)[number];

/**
 * Counts what a trip delete is about to delete that is OLDER than the trip itself, and logs a
 * warning when there is any. An entry older than its trip was created elsewhere and filed here
 * later — the 2026-11-28 incident moved a person's flights into an accepted trip and the delete
 * of that trip took them along. Called inside the delete's transaction, after the routes that
 * outlive the trip have left it.
 */
export async function warnOlderEntriesOnDelete(
  tx: DbTransaction,
  trip: { id: string; userId: string; createdAt: Date }
): Promise<Record<Cascaded, number>> {
  const older = { tripId: trip.id, createdAt: { lt: trip.createdAt } };
  const [stops, routes, expenses, journal, photos] = await Promise.all([
    tx.tripStop.count({ where: older }),
    tx.tripRoute.count({ where: older }),
    tx.tripExpense.count({ where: older }),
    tx.tripJournalEntry.count({ where: older }),
    tx.tripPhoto.count({ where: older }),
  ]);
  const counts = { stops, routes, expenses, journal, photos };
  if (CASCADED.some((k) => counts[k] > 0)) {
    logger.warn(
      { tripId: trip.id, userId: trip.userId, olderThanTrip: counts },
      "[Trips] Deleting a trip takes entries created before the trip itself"
    );
  }
  return counts;
}
