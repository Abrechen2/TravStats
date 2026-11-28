import { z } from "zod";
import { prisma, type DbTransaction } from "../../db";
import { AppError } from "../../middleware/errorHandler";
import type { Prisma } from "../../prisma";
import { shareEntityTypeSchema } from "../../schemas/sharing";
import { restatusTrips } from "../trip/restatusTrips";
import { ADAPTERS } from "./adapters";
import { DERIVE } from "./deriveCopy";
import { copyInto } from "./copyInto";
import { fromWireEntries } from "./federation/wire/decode";
import { wireEntrySchema, type WireEntry } from "./federation/wire/shapes";
import { heldKeys, keyedDelegate } from "./keyOps";
import type { ShareEntity } from "./shareTypes";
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
        const done = await resolveTwin(tx, userId, notice, entity.data, choice);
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
      // Not propagated: the shared facts stay what the copy held — they are written onto the own
      // row, so nothing received since the notice is lost; its private fields stay. The copy goes
      // first, so the key is never held twice.
      await adapter.remove(tx, copy.id);
      await adapter.apply(tx, ownRow, copy.facts, Object.keys(copy.facts));
      await delegate.update({
        where: { id: own.id },
        data: { shareKey: notice.entityKey, tripId: copy.tripId },
      });
      await DERIVE[entity.data](tx, own.id, userId);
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

type NoticeRow = { groupId: string | null; entityKey: string | null; after: Prisma.JsonValue };

/**
 * A resync's twin: the reader holds the same entry on the shared trip under another key (or none).
 * - `link`: their row takes the incoming key — the smaller of the two, so both sides end on one
 *   (`resyncTwins.ts`). Rows of this server's group members holding the row's old key follow, so
 *   no copy here loses its pair. Nothing is copied and no fact is written.
 * - `keep`: the sender's entry is copied after all, from the wire form the notice stored.
 */
async function resolveTwin(
  tx: DbTransaction,
  userId: string,
  notice: NoticeRow,
  entity: ShareEntity,
  choice: DuplicateChoice
): Promise<{ resolved: "linked" | "kept"; entryId: string }> {
  const parsed = duplicateSchema.parse(notice.after);
  const key = notice.entityKey;
  const groupId = notice.groupId;
  if (!key || !groupId) throw unavailable("This notice names no possible duplicate");
  const tripId = parsed.possibleDuplicate.tripId;
  const trip = await tx.trip.findFirst({
    where: { id: tripId, userId, shareGroupId: groupId },
    select: { id: true },
  });
  if (!trip) throw unavailable("The trip is no longer shared");
  const delegate = keyedDelegate(tx, entity);
  const held = await heldKeys(tx, entity, userId, tripId, [key]);
  if (held.has(key)) return { resolved: "linked", entryId: held.get(key) as string };
  if (choice === "keep") {
    // Stored as it travels; read back through the wire's own codecs (dates, references).
    const stored = wireEntrySchema.safeParse((notice.after as Prisma.JsonObject).twinSource);
    if (!stored.success) throw unavailable("This notice carries no entry to copy");
    const [{ row }] = await fromWireEntries(tx, [stored.data as WireEntry]);
    const copy = await copyInto(tx, entity, row, { userId, tripId });
    if (!copy) throw new AppError("The entry could not be copied", 409, "SHARE_COPY_NOT_FOUND");
    await restatusTrips([tripId], tx);
    return { resolved: "kept", entryId: copy.id };
  }
  const ownId = parsed.possibleDuplicate.entryId;
  const [own] = await delegate.findMany({
    where: { id: ownId, tripId, ...(entity === "stop" ? {} : { userId }) },
    select: { id: true, shareKey: true },
  });
  if (!own) throw new AppError("Your own entry no longer exists", 409, "SHARE_COPY_NOT_FOUND");
  if (own.shareKey && own.shareKey < key)
    throw unavailable("Your entry keeps its key; the other side links it");
  if (own.shareKey) {
    const members = await tx.trip.findMany({
      where: { shareGroupId: groupId },
      select: { id: true },
    });
    await delegate.updateMany({
      where: { shareKey: own.shareKey, tripId: { in: members.map((m) => m.id) } },
      data: { shareKey: key },
    });
  } else {
    await delegate.update({ where: { id: own.id }, data: { shareKey: key } });
  }
  return { resolved: "linked", entryId: own.id };
}
