import { prisma, type DbTransaction } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import type { Prisma } from "../../../prisma";
import { restatusTrips } from "../../trip/restatusTrips";
import { ADAPTERS, type ShareEntity } from "../adapters";
import { copyInto, joinedMeta } from "../copyInto";
import { DERIVE } from "../deriveCopy";
import { revivedRecord } from "../factValues";
import { noticeMeta, recordEntryNotice, SHARE_TX_TIMEOUT_MS } from "../propagate";
import { asPropagation } from "../propagationGuard";
import { removeOwnCopy } from "../undo";
import { ownCopyOf, readUpdate } from "./changes";
import { closeIfEmpty, pendingSource } from "./record";
import { pendingItemView, type PendingItemView } from "./view";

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
  const chosen = read.groups.filter((g) =>
    pick ? pick.has(g.id) : !(how === "apply" && g.downgrade)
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
  const copy = await asPropagation(() =>
    copyInto(tx, entity, source, { userId: item.userId, tripId: item.tripId })
  );
  if (!copy) return;
  // A copy that may duplicate an own entry still asks, through the notice that offers the link.
  if (copy.duplicateOf) {
    const [loaded] = await ADAPTERS[entity].load(tx, [copy.id]);
    await recordEntryNotice(tx, {
      recipient,
      groupId: item.groupId,
      actorId: null,
      kind: "created",
      entity,
      shareKey: row.entityKey,
      after: { ...noticeMeta(loaded ?? source, recipient, copy.id), ...joinedMeta(copy) },
    });
  }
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

/** Decide the changes of one open item: `changeIds` names them, or all (apply: all but downgrades). */
export async function decidePending(
  userId: string,
  itemId: string,
  how: Decision,
  changeIds?: readonly string[]
): Promise<PendingDecisionResult> {
  return prisma.$transaction(
    async (tx) => {
      const item = await tx.sharePendingItem.findFirst({
        where: { id: itemId, userId, handledAt: null },
        include: { changes: { orderBy: { createdAt: "asc" } } },
      });
      if (!item) throw notFound();
      const pick = changeIds ? new Set(changeIds) : null;
      if (pick) {
        const known = new Set(item.changes.map((r) => r.id));
        // A group id is `<row id>.<group>`: the row must be this item's.
        const missing = [...pick].filter((id) => !known.has(id.split(".")[0]));
        if (missing.length > 0) throw notFound();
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
