import { prisma, type DbTransaction } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import type { Prisma } from "../../../prisma";
import { restatusTrips } from "../../trip/restatusTrips";
import { ADAPTERS, type ShareEntity } from "../adapters";
import { copyInto, joinedMeta } from "../copyInto";
import { heldKeys } from "../keyOps";
import { DERIVE } from "../deriveCopy";
import { revivedRecord } from "../factValues";
import { noticeMeta, recordEntryNotice, SHARE_TX_TIMEOUT_MS } from "../propagate";
import { asPropagation } from "../propagationGuard";
import { removeOwnCopy } from "../undo";
import { acceptedParties } from "../members";
import { mayReach } from "../federation/roster";
import { ownCopyOf, readUpdate } from "./changes";
import { isMootUpdate } from "./moot";
import { closeIfEmpty, pendingSource } from "./record";
import { pendingItemView, type PendingItemView } from "./view";
import { oneAtATime, prepareDocuments, settleStaged } from "../documents/transfer";

/**
 * Confirming or refusing held changes (owner, 2026-11-28). A confirmed change is written onto the
 * person's own copy through the same adapter write and re-derivation as the link's settle step;
 * "Alle übernehmen" leaves out every change the quality rule calls a downgrade, and every delete
 * (they stay pending, to be taken one by one). A refused change touches nothing. A confirmed delete removes the
 * person's copy (or unkeys their own original) like the notice action did.
 *
 * The write is the person's own and is NOT sent on: the sender holds those values already.
 */

type Decision = "apply" | "reject";

export interface PendingDecisionResult {
  /** Changes taken (or refused) by this call. */
  decided: number;
  /** Downgrades and deletes "apply all" left pending. */
  skipped: number;
  item: PendingItemView | null;
}

const notFound = () => new AppError("Pending change not found", 404, "SHARE_PENDING_NOT_FOUND");

const asObject = (v: Prisma.JsonValue | null | undefined): Prisma.JsonObject =>
  v && typeof v === "object" && !Array.isArray(v) ? v : {};

type Item = Prisma.SharePendingItemGetPayload<{ include: { changes: true } }>;
type Row = Item["changes"][number];

/** Which of a row's changes this call acts on: the named ones, or (null) all but downgrades. */
type Selection = ReadonlySet<string> | null;

async function decideUpdate(
  tx: DbTransaction,
  item: Item,
  row: Row,
  how: Decision,
  pick: Selection
): Promise<{ decided: number; skipped: number }> {
  const entity = row.entityType as ShareEntity;
  const copy = await ownCopyOf(tx, item.userId, item.groupId, entity, row.entityKey);
  if (!copy) {
    // Their copy is gone: the change has nothing left to land on.
    await tx.sharePendingChange.delete({ where: { id: row.id } });
    return { decided: 0, skipped: 0 };
  }
  const read = readUpdate(row, copy);
  // A bare row id names every group of the row.
  const chosen = read.groups.filter((g) =>
    pick ? pick.has(g.id) || pick.has(row.id) : !(how === "apply" && g.downgrade)
  );
  const skipped = pick ? 0 : read.groups.length - chosen.length;
  const left = read.groups.filter((g) => !chosen.includes(g));
  // Derived facts follow the last group decided; until then they wait with the rest.
  const keys = [
    ...chosen.flatMap((g) => g.group.facts),
    ...(left.length === 0 ? read.recomputed : []),
  ];
  if (how === "apply" && chosen.length > 0) {
    const values = revivedRecord(row.after);
    await asPropagation(async () => {
      await ADAPTERS[entity].apply(tx, copy, values, keys, copy.facts);
      await DERIVE[entity](tx, copy.id, item.userId);
    });
  }
  if (left.length === 0) await tx.sharePendingChange.delete({ where: { id: row.id } });
  else {
    const drop = (v: Prisma.JsonValue | null) => {
      const o = { ...asObject(v) };
      for (const k of keys) delete o[k];
      return o;
    };
    await tx.sharePendingChange.update({
      where: { id: row.id },
      data: {
        after: drop(row.after),
        senderBefore: drop(row.senderBefore),
        held: drop(row.held),
        conflicts: row.conflicts.filter((k) => !keys.includes(k)),
      },
    });
  }
  return { decided: chosen.length, skipped };
}

async function applyCreate(tx: DbTransaction, item: Item, row: Row): Promise<void> {
  const entity = row.entityType as ShareEntity;
  const source = pendingSource(row);
  const recipient = { id: item.tripId, userId: item.userId };
  // Already there (a resync, or a second accept): confirming never copies an entry twice.
  const held = await heldKeys(tx, entity, item.userId, item.tripId, [row.entityKey]);
  if (held.has(row.entityKey)) return;
  const copy = await asPropagation(() =>
    copyInto(tx, entity, source, { userId: item.userId, tripId: item.tripId })
  );
  if (!copy) return;
  // A joined own entry and a possible duplicate keep the notice the copy path always wrote: the
  // join's notice is how a later delete tells the person's original from a copy (ownOriginal.ts),
  // and the duplicate's is where they link the two. A plain join is history, read at once.
  const meta = joinedMeta(copy);
  if (Object.keys(meta).length === 0) return;
  const [loaded] = await ADAPTERS[entity].load(tx, [copy.id]);
  const noticeId = await recordEntryNotice(tx, {
    recipient,
    groupId: item.groupId,
    actorId: null,
    kind: "created",
    entity,
    shareKey: row.entityKey,
    after: { ...noticeMeta(loaded ?? source, recipient, copy.id), ...meta },
  });
  if (!copy.duplicateOf)
    await tx.shareNotice.update({ where: { id: noticeId }, data: { readAt: new Date() } });
}

async function decideRow(
  tx: DbTransaction,
  item: Item,
  row: Row,
  how: Decision,
  pick: Selection
): Promise<{ decided: number; skipped: number }> {
  if (row.kind === "update") return decideUpdate(tx, item, row, how, pick);
  if (pick && !pick.has(row.id)) return { decided: 0, skipped: 0 };
  // "Löschen nur melden": "apply all" never deletes; a delete is taken only when named.
  if (!pick && how === "apply" && row.kind === "delete") return { decided: 0, skipped: 1 };
  const entity = row.entityType as ShareEntity;
  if (how === "apply" && row.kind === "create") await applyCreate(tx, item, row);
  if (how === "apply" && row.kind === "delete") {
    const own = await ownCopyOf(tx, item.userId, item.groupId, entity, row.entityKey);
    if (own) await removeOwnCopy(tx, item.userId, entity, own, item.groupId);
  }
  await tx.sharePendingChange.delete({ where: { id: row.id } });
  return { decided: 1, skipped: 0 };
}

/**
 * A confirmation writes only while the sharing still stands: the person's trip is still in the
 * item's group, and a consent with the sender is still accepted. After a leave, a detach or a
 * withdrawn consent the item is gone for them (404), never a write into a trip that left.
 */
async function requireStillShared(tx: DbTransaction, item: Item): Promise<void> {
  const trip = await tx.trip.findFirst({
    where: { id: item.tripId, userId: item.userId, shareGroupId: item.groupId },
    select: { id: true },
  });
  if (!trip) throw notFound();
  const author = asObject(item.author);
  const me = { kind: "user" as const, id: item.userId };
  let others: { kind: "user" | "remote"; id: string }[] = [];
  if (author.kind === "user" && typeof author.id === "string")
    others = [{ kind: "user", id: author.id }];
  else if (author.kind === "remote") {
    // Through the person's own pairing with the author: that pairing's consent must hold.
    const pairing =
      typeof author.pairingId === "string"
        ? await tx.remoteShareAccount.findFirst({
            where: { id: author.pairingId, userId: item.userId },
            select: { id: true },
          })
        : null;
    if (pairing) others = [{ kind: "remote", id: pairing.id }];
    else {
      // Relayed, or reached through another member here: the person's yes on the roster (F-S4e).
      const ref = typeof author.ref === "string" ? author.ref : null;
      const ok = await mayReach(tx, item.groupId, item.userId, { pairingId: null, ref });
      if (!ok) throw notFound();
      return;
    }
  }
  if (others.length === 0 || (await acceptedParties(tx, me, others)).size === 0) throw notFound();
}

/** Every id the item answers to now; a named id it does not know is a 404, never a silent no-op. */
async function requireKnown(tx: DbTransaction, item: Item, pick: ReadonlySet<string>) {
  const known = new Set<string>();
  for (const row of item.changes) {
    known.add(row.id);
    if (row.kind !== "update") continue;
    const copy = await ownCopyOf(
      tx,
      item.userId,
      item.groupId,
      row.entityType as ShareEntity,
      row.entityKey
    );
    if (copy) for (const g of readUpdate(row, copy).groups) known.add(g.id);
  }
  if ([...pick].some((id) => !known.has(id))) throw notFound();
}

/** The update groups of an item that are moot right now (never a conflict or a downgrade). */
async function mootChangeIds(tx: DbTransaction, item: Item): Promise<Set<string>> {
  const out = new Set<string>();
  for (const row of item.changes) {
    if (row.kind !== "update") continue;
    const copy = await ownCopyOf(
      tx,
      item.userId,
      item.groupId,
      row.entityType as ShareEntity,
      row.entityKey
    );
    if (!copy) continue;
    const read = readUpdate(row, copy);
    for (const g of read.groups) if (isMootUpdate(g, copy.facts, read.merged)) out.add(g.id);
  }
  return out;
}

/**
 * Decide the changes of one open item: `changeIds` names them, or all (apply: all but downgrades).
 * A document create's bytes are brought here first, outside the transaction (`documents/transfer`);
 * a refusal there (size, type, hash, budget, quota, unreachable) refuses the whole call before
 * anything is written. Quarantine is emptied either way.
 */
export async function decidePending(
  userId: string,
  itemId: string,
  how: Decision,
  changeIds?: readonly string[],
  onlyMoot = false
): Promise<PendingDecisionResult> {
  if (onlyMoot && how !== "reject") throw new AppError("onlyMoot needs reject", 400);
  if (how !== "apply") return decideInTransaction(userId, itemId, how, changeIds, onlyMoot);
  // Held from the budget check to the commit: a second confirmation sees this one's bytes.
  return oneAtATime(userId, async () => {
    const staged = await prepareDocuments(userId, itemId, changeIds);
    let committed = false;
    try {
      const result = await decideInTransaction(userId, itemId, how, changeIds, onlyMoot);
      committed = true;
      return result;
    } finally {
      await settleStaged(userId, staged, committed);
    }
  });
}

async function decideInTransaction(
  userId: string,
  itemId: string,
  how: Decision,
  changeIds?: readonly string[],
  onlyMoot = false
): Promise<PendingDecisionResult> {
  return prisma.$transaction(
    async (tx) => {
      // The item's row lock: a change arriving meanwhile waits for this decision (record.ts).
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM share_pending_items
        WHERE id = ${itemId} AND user_id = ${userId} AND handled_at IS NULL
        FOR UPDATE`;
      if (locked.length === 0) throw notFound();
      const item = await tx.sharePendingItem.findFirst({
        where: { id: itemId, userId, handledAt: null },
        include: { changes: { orderBy: { createdAt: "asc" } } },
      });
      if (!item) throw notFound();
      if (how === "apply") await requireStillShared(tx, item);
      let pick = changeIds ? new Set(changeIds) : null;
      if (pick) await requireKnown(tx, item, pick);
      // "Close moot": judged again HERE under the item's lock, so a change that arrived after the
      // person's list was read survives — only what is still moot is refused.
      if (onlyMoot) {
        if (how !== "reject") throw new AppError("onlyMoot needs reject", 400);
        const moot = await mootChangeIds(tx, item);
        pick = new Set([...(pick ?? moot)].filter((id) => moot.has(id)));
        if (pick.size === 0)
          return { decided: 0, skipped: 0, item: await pendingItemView(tx, userId, item.id) };
      }
      let decided = 0;
      let skipped = 0;
      for (const row of item.changes) {
        const r = await decideRow(tx, item, row, how, pick);
        decided += r.decided;
        skipped += r.skipped;
      }
      await restatusTrips([item.tripId], tx);
      await tx.sharePendingItem.update({
        where: { id: item.id },
        data:
          how === "apply"
            ? { applied: { increment: decided } }
            : { rejected: { increment: decided } },
      });
      await closeIfEmpty(tx, item.id);
      return { decided, skipped, item: await pendingItemView(tx, userId, item.id) };
    },
    { timeout: SHARE_TX_TIMEOUT_MS }
  );
}
