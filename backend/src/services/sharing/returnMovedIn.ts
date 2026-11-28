import { z } from "zod";
import type { DbTransaction } from "../../db";
import logger from "../../utils/logger";
import { restatusTrips } from "../trip/restatusTrips";
import { keyedDelegate } from "./keyOps";
import { ADAPTERS } from "./adapters";
import { SHARE_ENTITIES, type ShareEntity } from "./shareTypes";

/**
 * Only a type with `ownMatches` was ever joined, so only those were ever moved in (flight and
 * ferry). Both keep their row when a trip is deleted (trip link set null), so an entry this
 * cannot send home still survives a delete.
 */
const movable = (type: string | null): ShareEntity | undefined =>
  SHARE_ENTITIES.find((e) => e === type && ADAPTERS[e].ownMatches);

const movedInSchema = z.object({
  entryId: z.string(),
  movedFrom: z.object({ tripId: z.string(), tripName: z.string() }),
});

/**
 * Before 2026-11-28 a share or an accept MOVED the recipient's own entry from another of their
 * trips onto the group trip (keyed, the notice's `after.movedFrom` naming where it came from).
 * When that trip leaves its group or is deleted, every such entry still on it goes back to the
 * trip it came from, unkeyed, and its notice counts as undone — so a later delete of the
 * accepted trip's "copies" can never reach an original. An entry whose former trip is gone
 * stays where it is; nothing is ever deleted here. The notice names the entry by id AND key, so
 * a later row that took the same key is never mistaken for the moved one. Silent towards the others, like the undo.
 *
 * Runs before the trip's keys are cleared: the notice finds its entry by key.
 */
export async function returnMovedIn(
  tx: DbTransaction,
  userId: string,
  tripId: string,
  groupId: string
): Promise<number> {
  const notices = await tx.shareNotice.findMany({
    where: { userId, groupId, kind: "created", undoneAt: null, entityKey: { not: null } },
    select: { id: true, entityType: true, entityKey: true, after: true, readAt: true },
  });
  const touched = new Set<string>();
  let returned = 0;
  for (const notice of notices) {
    const moved = movedInSchema.safeParse(notice.after);
    const entity = movable(notice.entityType);
    if (!moved.success || !entity) continue;
    const delegate = keyedDelegate(tx, entity);
    const own = await delegate.findFirst({
      where: { id: moved.data.entryId, shareKey: notice.entityKey, tripId },
      select: { id: true },
    });
    if (!own) continue;
    const back = await tx.trip.findFirst({
      where: { id: moved.data.movedFrom.tripId, userId },
      select: { id: true },
    });
    if (!back) {
      logger.warn(
        { userId, tripId, entity, entryId: own.id },
        "[Sharing] A moved-in entry's former trip is gone; it stays on the trip"
      );
      continue;
    }
    // Not propagated: the entry was only ever the member's own; returning it undoes the move.
    await delegate.update({ where: { id: own.id }, data: { tripId: back.id, shareKey: null } });
    await tx.shareNotice.update({
      where: { id: notice.id },
      data: { undoneAt: new Date(), readAt: notice.readAt ?? new Date() },
    });
    touched.add(back.id);
    returned += 1;
  }
  if (touched.size > 0) await restatusTrips([tripId, ...touched], tx);
  return returned;
}
