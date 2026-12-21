/**
 * Twins found by a resync (rc.52, linked trips): an entry one side lacks by key, while that side
 * holds the same journey or stay under another key, or under none — "Emirates Palace 22.–25.04."
 * on both servers, never paired. Copying it would put the stay into the trip twice, so the resync
 * proposes linking the two instead, through the "possibly a duplicate" notice the inbox already
 * answers (`duplicateNotice.ts`, `twin` branch).
 *
 * Identity is the link's: the same journey by `isSameEntry` (`linkMatch.ts`), or the same thing
 * overlapping in time (`likelyDuplicate`, `linkDuplicates.ts`) — what the dry run of a link calls a
 * likely duplicate.
 *
 * One side acts, never both: a pair with two keys ends on the SMALLER key. The side holding the
 * larger key (or none) gets the proposal and, on "link", takes the smaller one; the side holding
 * the smaller key does nothing (`deferred`), because the resync's other direction reaches the
 * first side with exactly the mirror case. Two proposals that each re-key their own row would
 * swap the keys and leave the pair unlinked again.
 */
import type { DbTransaction } from "../../db";
import { AppError } from "../../middleware/errorHandler";
import type { Prisma } from "../../prisma";
import { restatusTrips } from "../trip/restatusTrips";
import { ADAPTERS, type SharedRow } from "./adapters";
import { DERIVE } from "./deriveCopy";
import type { ChangeAuthor } from "./federation/outbound";
import { fromWireEntries } from "./federation/wire/decode";
import { toWireEntries } from "./federation/wire/encode";
import { wireEntrySchema, type WireEntry } from "./federation/wire/shapes";
import { heldKeys, keyedDelegate, shareableIdsOnTrip } from "./keyOps";
import { likelyDuplicate } from "./linkDuplicates";
import { isSameEntry } from "./linkMatch";
import type { MemberTrip } from "./members";
import { recordedAuthor } from "./resyncAuthor";
import { settleFresher, verifiedSource } from "./linkFresher";
import { noticeMeta, recordEntryNotice } from "./propagate";
import type { ShareEntity } from "./shareTypes";

export type TwinOutcome =
  | { kind: "none" }
  | { kind: "proposed"; noticeId: string }
  | { kind: "deferred" }
  | { kind: "open" };

/** The recipient's own row on their trip that is the same entry as `source`, or null. */
export async function findTwin(
  tx: DbTransaction,
  entity: ShareEntity,
  source: SharedRow,
  recipient: MemberTrip
): Promise<SharedRow | null> {
  const ids = await shareableIdsOnTrip(tx, entity, recipient.userId, recipient.id);
  if (ids.length === 0) return null;
  const rows = (await ADAPTERS[entity].load(tx, ids)).filter(
    (r) => !r.excluded && !r.withheld && r.shareKey !== source.shareKey
  );
  const same = rows.find((r) => isSameEntry(entity, source.facts, r.facts));
  if (same) return same;
  for (const row of rows) {
    if (likelyDuplicate({ entity, row: source }, [{ entity, row }])) return row;
  }
  return null;
}

/**
 * What a resync does with `source`, which `recipient` lacks by key: `none` when there is no twin
 * (the caller copies), otherwise a proposal, an already open one, or nothing on the side that
 * keeps its smaller key. Nothing is copied here.
 */
export async function proposeTwin(
  tx: DbTransaction,
  entity: ShareEntity,
  source: SharedRow,
  recipient: MemberTrip,
  groupId: string,
  author: ChangeAuthor
): Promise<TwinOutcome> {
  const key = source.shareKey as string;
  const twin = await findTwin(tx, entity, source, recipient);
  if (!twin) return { kind: "none" };
  if (keepsItsKey(twin.shareKey, key)) return { kind: "deferred" };
  const open = await tx.shareNotice.findFirst({
    where: {
      userId: recipient.userId,
      groupId,
      kind: "created",
      entityKey: key,
      undoneAt: null,
      after: { path: ["possibleDuplicate", "twin"], equals: true },
    },
    select: { id: true, after: true },
  });
  const resolved = (open?.after as { possibleDuplicate?: { resolved?: string } } | null)
    ?.possibleDuplicate?.resolved;
  if (open && !resolved) return { kind: "open" };
  const trip = await tx.trip.findUnique({
    where: { id: recipient.id },
    select: { name: true },
  });
  const [wire] = await toWireEntries(tx, entity, [source]);
  const noticeId = await recordEntryNotice(tx, {
    recipient,
    groupId,
    ...(author.kind === "user" ? { actorId: author.id } : { author }),
    kind: "created",
    entity,
    shareKey: key,
    after: {
      ...noticeMeta(source, recipient, twin.id),
      // A wire row carries no label ("einen Eintrag" on 354 notices, forgejo#453): the reader's own
      // row is the same entry and names it.
      label: source.label || twin.label,
      possibleDuplicate: {
        entryId: twin.id,
        tripId: recipient.id,
        tripName: trip?.name ?? "",
        twin: true,
      },
      // What "keep both" copies: the sender's entry as the wire carries it.
      twinSource: wire as unknown as Prisma.InputJsonObject,
    },
  });
  return { kind: "proposed", noticeId };
}

const unavailable = (message: string) => new AppError(message, 409, "SHARE_UNDO_UNAVAILABLE");

/**
 * Whether the reader's own row holds the smaller key and so keeps it: the OTHER side links, this
 * one has nothing to answer but "keep both". One comparison for `resolveTwin` and the inbox flag.
 */
export const keepsItsKey = (ownKey: string | null, incomingKey: string): boolean =>
  !!ownKey && ownKey < incomingKey;

/** The twin notice's own fields, as `duplicateNotice.ts` parsed them. */
interface TwinDuplicate {
  entryId: string;
  tripId: string;
}

/**
 * Answer a resync's twin notice. The reader holds the same entry on the shared trip under another
 * key (or none).
 * - `link`: only the reader's own row takes the incoming key — the smaller of the two, so both
 *   sides end on one — and only when no row of the group here holds that key yet (a peer chose
 *   it). Every server of the group is then sent the row under the new key (`resend`, gated by the
 *   recorded author): a copy there under the old key meets it as a twin of its own and is proposed
 *   for linking the same way. Nothing is copied and no fact is written.
 * - `keep`: the sender's entry is copied after all, from the wire form the notice stored — a new
 *   row, never a join with the reader's own (that would be "link" without asking).
 */
export async function resolveTwin(
  tx: DbTransaction,
  userId: string,
  notice: {
    groupId: string | null;
    entityKey: string | null;
    actorId?: string | null;
    after: Prisma.JsonValue;
  },
  entity: ShareEntity,
  choice: "link" | "keep",
  dup: TwinDuplicate
): Promise<{ resolved: "linked" | "kept"; entryId: string }> {
  const key = notice.entityKey;
  const groupId = notice.groupId;
  if (!key || !groupId) throw unavailable("This notice names no possible duplicate");
  const tripId = dup.tripId;
  const trip = await tx.trip.findFirst({
    where: { id: tripId, userId, shareGroupId: groupId },
    select: { id: true },
  });
  if (!trip) throw unavailable("The trip is no longer shared");
  if (choice === "keep") {
    // Arrived meanwhile (a later resend or change): nothing to copy twice.
    const held = await heldKeys(tx, entity, userId, tripId, [key]);
    const id = held.get(key) ?? (await keepTwin(tx, userId, notice, entity, tripId));
    return { resolved: "kept", entryId: id };
  }
  const delegate = keyedDelegate(tx, entity);
  const [own] = await delegate.findMany({
    where: { id: dup.entryId, tripId, ...(entity === "stop" ? {} : { userId }) },
    select: { id: true, shareKey: true },
  });
  if (!own) throw new AppError("Your own entry no longer exists", 409, "SHARE_COPY_NOT_FOUND");
  if (keepsItsKey(own.shareKey, key))
    throw new AppError(
      "Your entry keeps its key; the other side links it",
      409,
      "SHARE_TWIN_WAITING_FOR_PEER"
    );
  // Still the entry the proposal named: an edit since the notice makes it something else.
  const source = await twinSource(tx, notice);
  const [ownRow] = await ADAPTERS[entity].load(tx, [own.id]);
  if (!ownRow || !sameAs(entity, source, ownRow))
    throw unavailable("Your entry has changed since; it is no longer the same entry");
  // The incoming key may have been chosen by a peer, and so may the stored source: never merge
  // onto a key another row here already holds, unless the record names the notice's sender as
  // who brought that key in (the row is their entry or a copy of it). A row of the reader's own
  // must be exactly this entry (`isSameEntry`, not a likely duplicate).
  const members = await tx.trip.findMany({
    where: { shareGroupId: groupId },
    select: { id: true },
  });
  const holders = await delegate.findMany({
    where: {
      shareKey: key,
      id: { not: own.id },
      OR: [
        { tripId: { in: members.map((m) => m.id) } },
        ...(entity === "stop" ? [] : [{ userId }]),
      ],
    },
    select: { id: true, shareKey: true },
  });
  const loaded =
    holders.length > 0
      ? await ADAPTERS[entity].load(
          tx,
          holders.map((h) => h.id)
        )
      : [];
  const fromSender =
    holders.length === 0 || isSender(notice, await recordedAuthor(tx, groupId, key));
  const mine = loaded.filter((r) => r.userId === userId);
  const refused =
    loaded.length !== holders.length ||
    !fromSender ||
    mine.some((r) => !isSameEntry(entity, ownRow.facts, r.facts));
  if (refused)
    throw new AppError(
      "Another entry of this shared trip already holds that key",
      409,
      "SHARE_TWIN_KEY_TAKEN"
    );
  if (mine.length > 0) return { resolved: "linked", entryId: mine[0].id };
  // Only the reader's own row, and nothing is sent: the other side holds the key already, and any
  // other server's resync finds the pair by key from here on.
  await delegate.update({ where: { id: own.id }, data: { shareKey: key } });
  return { resolved: "linked", entryId: own.id };
}

async function keepTwin(
  tx: DbTransaction,
  userId: string,
  notice: {
    groupId: string | null;
    entityKey: string | null;
    actorId?: string | null;
    after: Prisma.JsonValue;
  },
  entity: ShareEntity,
  tripId: string
): Promise<string> {
  // What the reader saw: the entry the notice stored. What its sender changed since (verified
  // as the notice's sender) arrives through the normal flow (`linkFresher.ts`).
  const row = await twinSource(tx, notice);
  const id = await ADAPTERS[entity].createCopy(tx, row, userId, tripId);
  await DERIVE[entity](tx, id, userId);
  const source = await verifiedSource(tx, entity, notice.groupId, notice.entityKey, userId, notice);
  if (source && notice.groupId && notice.entityKey)
    await settleFresher(tx, {
      entity,
      rowId: id,
      written: row.facts,
      seen: row.facts,
      source,
      reader: { id: tripId, userId },
      groupId: notice.groupId,
      shareKey: notice.entityKey,
    });
  await restatusTrips([tripId], tx);
  return id;
}

/** The sender's entry the notice stored, read back through the wire's own codecs. */
async function twinSource(tx: DbTransaction, notice: { after: Prisma.JsonValue }) {
  const stored = wireEntrySchema.safeParse((notice.after as Prisma.JsonObject).twinSource);
  if (!stored.success) throw unavailable("This notice carries no entry to copy");
  const [{ row }] = await fromWireEntries(tx, [stored.data as WireEntry]);
  return row;
}

/** Whether `row` is the same entry as `source`, by the link's rules. */
const sameAs = (entity: ShareEntity, source: SharedRow, row: SharedRow): boolean =>
  isSameEntry(entity, source.facts, row.facts) ||
  !!likelyDuplicate({ entity, row: source }, [{ entity, row }]);

/** Whether the record's author of a key is who the notice names as its sender. */
function isSender(
  notice: { actorId?: string | null; after: Prisma.JsonValue },
  author: ChangeAuthor | null
): boolean {
  if (!author) return false;
  if (author.kind === "user") return !!notice.actorId && notice.actorId === author.id;
  const remote = (
    notice.after as { remoteActor?: { displayName?: string; origin?: string } } | null
  )?.remoteActor;
  return remote?.origin === author.origin && remote?.displayName === author.displayName;
}
