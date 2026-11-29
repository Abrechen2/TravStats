import { z } from "zod";
import { prisma } from "../../db";
import { AppError } from "../../middleware/errorHandler";
import type { Prisma } from "../../prisma";
import { shareEntityTypeSchema } from "../../schemas/sharing";
import { restatusTrips } from "../trip/restatusTrips";
import { ADAPTERS } from "./adapters";
import { DERIVE } from "./deriveCopy";
import { keyedDelegate } from "./keyOps";
import { resolveTwin } from "./resyncTwins";
import { seenKeys, settleFresher, verifiedSource } from "./linkFresher";
import { SHARE_TX_TIMEOUT_MS } from "./propagate";

/**
 * "Possibly a duplicate" (2026-11-28): a share copied an entry the reader also holds on another
 * trip of theirs, because an own entry on another trip is no longer moved. The notice offers:
 * - `link`: the two become one keyed row. The reader's own row takes the key and the shared
 *   facts (keeping their seat, their notes) and is filed on the shared trip; the copy goes. The notice then reads like a
 *   move-in (`movedFrom`), so undo, leaving and deleting the trip send it back to where it was,
 *   and "delete your copy too" never deletes it;
 * - `keep`: both stay; the notice only records the answer.
 */
export type DuplicateChoice = "link" | "keep";

const duplicateSchema = z.object({
  entryId: z.string(),
  possibleDuplicate: z.object({
    entryId: z.string(),
    tripId: z.string(),
    tripName: z.string(),
    resolved: z.enum(["linked", "kept"]).optional(),
    /** A resync's twin (`resyncTwins.ts`): no copy exists yet, `twinSource` is what "keep" copies. */
    twin: z.literal(true).optional(),
  }),
});

const unavailable = (message: string) => new AppError(message, 409, "SHARE_UNDO_UNAVAILABLE");

export async function resolveDuplicate(
  userId: string,
  noticeId: string,
  choice: DuplicateChoice
): Promise<{ resolved: "linked" | "kept"; entryId: string }> {
  return prisma.$transaction(
    async (tx) => {
      const notice = await tx.shareNotice.findFirst({ where: { id: noticeId, userId } });
      if (!notice) throw new AppError("Notice not found", 404, "SHARE_NOTICE_NOT_FOUND");
      const parsed = duplicateSchema.safeParse(notice.after);
      const entity = shareEntityTypeSchema.safeParse(notice.entityType);
      if (notice.kind !== "created" || !parsed.success || !entity.success || entity.data === "trip")
        throw unavailable("This notice names no possible duplicate");
      const dup = parsed.data.possibleDuplicate;
      if (dup.resolved || notice.undoneAt) throw unavailable("This duplicate was already answered");
      const after = notice.after as Prisma.JsonObject;
      const answered = (resolved: "linked" | "kept", extra: Prisma.JsonObject = {}) =>
        tx.shareNotice.update({
          where: { id: notice.id },
          data: {
            readAt: notice.readAt ?? new Date(),
            after: { ...after, ...extra, possibleDuplicate: { ...dup, resolved } },
          },
        });
      if (dup.twin) {
        const done = await resolveTwin(tx, userId, notice, entity.data, choice, dup);
        await answered(done.resolved, { entryId: done.entryId });
        return done;
      }
      if (choice === "keep") {
        await answered("kept");
        return { resolved: "kept" as const, entryId: parsed.data.entryId };
      }

      const delegate = keyedDelegate(tx, entity.data);
      const adapter = ADAPTERS[entity.data];
      const copy =
        notice.entityKey && notice.groupId
          ? (await adapter.copiesOf(tx, notice.entityKey, notice.groupId)).find(
              (r) => r.userId === userId && r.id === parsed.data.entryId
            )
          : undefined;
      if (!copy || !copy.tripId)
        throw new AppError("The copy no longer exists", 409, "SHARE_COPY_NOT_FOUND");
      const own = await delegate.findFirst({
        where: { id: dup.entryId, userId, shareKey: null },
        select: { id: true },
      });
      if (!own) throw new AppError("Your own entry no longer exists", 409, "SHARE_COPY_NOT_FOUND");
      const [ownRow] = await adapter.load(tx, [own.id]);
      // Moved since the notice: linking would record the wrong trip to send it back to.
      if (ownRow.tripId !== dup.tripId) throw unavailable("Your own entry has moved since");
      // Not propagated. Only what the reader has seen is written — their copy's facts — and none
      // that would downgrade their own row (the copy may hold the entry as it was on the notice's
      // day). Private fields stay. The copy goes first, so the key is never held twice.
      const seen = copy.facts;
      const keys = seenKeys(entity.data, ownRow.facts, seen);
      await adapter.remove(tx, copy.id);
      await adapter.apply(tx, ownRow, seen, keys);
      await delegate.update({
        where: { id: own.id },
        data: { shareKey: notice.entityKey, tripId: copy.tripId },
      });
      await DERIVE[entity.data](tx, own.id, userId);
      // What the sender changed since: held for confirmation, or written in auto mode.
      const source = await verifiedSource(
        tx,
        entity.data,
        notice.groupId,
        notice.entityKey,
        userId,
        notice
      );
      if (source)
        await settleFresher(tx, {
          entity: entity.data,
          rowId: own.id,
          written: { ...ownRow.facts, ...Object.fromEntries(keys.map((k) => [k, seen[k]])) },
          seen,
          source,
          reader: { id: copy.tripId, userId },
          groupId: notice.groupId as string,
          shareKey: notice.entityKey as string,
        });
      await answered("linked", {
        entryId: own.id,
        joined: true,
        movedFrom: { tripId: dup.tripId, tripName: dup.tripName },
      });
      await restatusTrips([copy.tripId, dup.tripId], tx);
      return { resolved: "linked" as const, entryId: own.id };
    },
    { timeout: SHARE_TX_TIMEOUT_MS }
  );
}
