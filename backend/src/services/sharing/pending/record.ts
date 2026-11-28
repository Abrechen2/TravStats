import type { DbTransaction } from "../../../db";
import { Prisma } from "../../../prisma";
import type { ShareEntity, SharedRow } from "../adapters";
import { jsonSubset, revivedRecord, toJsonFact, type FactRecord } from "../factValues";
import type { MemberTrip } from "../members";
import type { ChangeAuthor } from "../federation/outbound";

/**
 * Holding another member's change for confirmation (owner, 2026-11-28): "wenn einer von uns
 * beiden was ändert, kriegt der jeweils andere einen Eintrag im Postfach … als einen Eintrag für
 * die eine Reise … die erweitert sich selbstständig."
 *
 * One OPEN item per recipient, group and sender; each entry has at most one change row in it,
 * and a later change merges into that row:
 * - an update to a fact already pending replaces its value, and keeps what the sender and the
 *   copy held before the FIRST pending change (so the second of two quick edits is no conflict);
 * - an update to an entry that is only pending as a create patches the create's facts;
 * - a delete replaces a pending update, and cancels a pending create (nothing was ever applied).
 */

export interface HoldTarget {
  recipient: MemberTrip;
  groupId: string;
  author: ChangeAuthor;
  entity: ShareEntity;
  shareKey: string;
  label: string | null;
}

const asObject = (v: Prisma.JsonValue | null | undefined): Prisma.JsonObject =>
  v && typeof v === "object" && !Array.isArray(v) ? v : {};

/** Who sent a change, as the key of their open item. */
export function senderKeyOf(author: ChangeAuthor): string {
  if (author.kind === "user") return `user:${author.id}`;
  return `remote:${author.origin}:${author.ref ?? author.pairingId ?? author.displayName}`;
}

function authorJson(author: ChangeAuthor): Prisma.InputJsonObject {
  if (author.kind === "user") return { kind: "user", id: author.id };
  return {
    kind: "remote",
    displayName: author.displayName,
    origin: author.origin,
    ...(author.via ? { via: author.via } : {}),
    ...(author.pairingId ? { pairingId: author.pairingId } : {}),
    ...(author.ref ? { ref: author.ref } : {}),
  };
}

/**
 * A member's trip left the group (leave, a deleted trip, a withdrawn consent — `detach.ts`):
 * the open items it holds there go, and so do the items its changes opened for the others.
 * Handled items stay as history.
 */
export async function dropOpenItemsOnDeparture(
  c: DbTransaction,
  userId: string,
  groupId: string
): Promise<void> {
  await c.sharePendingItem.deleteMany({
    where: { groupId, handledAt: null, OR: [{ userId }, { senderKey: `user:${userId}` }] },
  });
}

async function openItem(c: DbTransaction, t: HoldTarget): Promise<string> {
  const senderKey = senderKeyOf(t.author);
  const found = await c.sharePendingItem.findFirst({
    where: { userId: t.recipient.userId, groupId: t.groupId, senderKey, handledAt: null },
    select: { id: true },
  });
  if (found) {
    // Touched, so the item moves to the top of the inbox as it grows. The update also takes the
    // row's lock: a decision holding it (decide.ts) finishes first, and an item it closed meanwhile
    // matches no longer, so the change opens a new item instead of joining a handled one.
    const touched = await c.sharePendingItem.updateMany({
      where: { id: found.id, handledAt: null },
      data: { updatedAt: new Date() },
    });
    if (touched.count === 1) return found.id;
  }
  const created = await c.sharePendingItem.create({
    data: {
      userId: t.recipient.userId,
      groupId: t.groupId,
      tripId: t.recipient.id,
      senderKey,
      author: authorJson(t.author),
    },
    select: { id: true },
  });
  return created.id;
}

/** An open item with no change left: gone when nothing was decided in it, else handled. */
export async function closeIfEmpty(c: DbTransaction, itemId: string): Promise<void> {
  const left = await c.sharePendingChange.count({ where: { itemId } });
  if (left > 0) return;
  const item = await c.sharePendingItem.findUnique({ where: { id: itemId } });
  if (!item || item.handledAt) return;
  if (item.applied + item.rejected === 0)
    await c.sharePendingItem.delete({ where: { id: itemId } });
  else await c.sharePendingItem.update({ where: { id: itemId }, data: { handledAt: new Date() } });
}

const changeKey = (itemId: string, t: Pick<HoldTarget, "entity" | "shareKey">) => ({
  itemId_entityType_entityKey: { itemId, entityType: t.entity, entityKey: t.shareKey },
});

/**
 * The open pending creates of one entry for the recipient, whoever sent them — each read again
 * under its item's row lock, so a decision on the item (decide.ts) cannot interleave.
 */
async function pendingCreates(
  c: DbTransaction,
  userId: string,
  groupId: string,
  entity: ShareEntity,
  shareKey: string
) {
  const found = await c.sharePendingChange.findMany({
    where: {
      kind: "create",
      entityType: entity,
      entityKey: shareKey,
      item: { userId, groupId, handledAt: null },
    },
    select: { id: true, itemId: true },
  });
  const rows = [];
  for (const f of found) {
    const locked = await c.sharePendingItem.updateMany({
      where: { id: f.itemId, handledAt: null },
      data: { updatedAt: new Date() },
    });
    if (locked.count === 0) continue;
    const row = await c.sharePendingChange.findUnique({ where: { id: f.id } });
    if (row?.kind === "create") rows.push(row);
  }
  return rows;
}

export interface HoldUpdateInput extends HoldTarget {
  copy: SharedRow;
  /** The new values; only `keys` are taken. */
  values: FactRecord;
  keys: readonly string[];
  /** What the sender held before this change. */
  senderBefore: FactRecord;
  /** Facts the receiving side found edited on both sides. */
  conflicts: readonly string[];
  /** Facts the copy already holds as sent: a pending value for them is moot. */
  settled?: readonly string[];
}

export async function holdUpdate(c: DbTransaction, input: HoldUpdateInput): Promise<void> {
  // Nothing new to hold: only a pending value the copy now holds anyway may need dropping.
  if (input.keys.length === 0) {
    const found = await c.sharePendingItem.findFirst({
      where: {
        userId: input.recipient.userId,
        groupId: input.groupId,
        senderKey: senderKeyOf(input.author),
        handledAt: null,
      },
      select: { id: true },
    });
    if (!found || (input.settled ?? []).length === 0) return;
  }
  const itemId = await openItem(c, input);
  const existing = await c.sharePendingChange.findUnique({ where: changeKey(itemId, input) });
  // Deleted at the sender already: a later edit there cannot happen; nothing to merge into.
  if (existing?.kind === "delete") return;
  const prior = existing?.kind === "update" ? existing : null;
  const after: Prisma.JsonObject = {
    ...asObject(prior?.after),
    ...jsonSubset(input.values, input.keys),
  };
  const senderBefore: Prisma.JsonObject = {
    ...jsonSubset(input.senderBefore, input.keys),
    ...asObject(prior?.senderBefore),
  };
  const held: Prisma.JsonObject = {
    ...jsonSubset(input.copy.facts, input.keys),
    ...asObject(prior?.held),
  };
  const already = new Set(Object.keys(asObject(prior?.after)));
  // A fact pending already keeps its verdict: the second of two edits is measured from the first.
  const conflicts = new Set([
    ...(prior?.conflicts ?? []),
    ...input.conflicts.filter((k) => !already.has(k)),
  ]);
  for (const k of input.settled ?? []) {
    delete after[k];
    delete senderBefore[k];
    delete held[k];
    conflicts.delete(k);
  }
  if (Object.keys(after).length === 0) {
    if (prior) await c.sharePendingChange.delete({ where: { id: prior.id } });
    await closeIfEmpty(c, itemId);
    return;
  }
  const data = {
    kind: "update",
    after,
    senderBefore,
    held,
    conflicts: [...conflicts].filter((k) => k in after),
    label: input.label ?? prior?.label ?? null,
  };
  await c.sharePendingChange.upsert({
    where: changeKey(itemId, input),
    update: data,
    create: { itemId, entityType: input.entity, entityKey: input.shareKey, ...data },
  });
}

/**
 * A change to an entry the recipient holds only as a pending create: the create takes the new
 * values, so confirming it later copies the entry as it is now. True when one was patched.
 */
export async function patchPendingCreate(
  c: DbTransaction,
  recipient: MemberTrip,
  groupId: string,
  entity: ShareEntity,
  shareKey: string,
  values: FactRecord,
  keys: readonly string[]
): Promise<boolean> {
  const rows = await pendingCreates(c, recipient.userId, groupId, entity, shareKey);
  for (const row of rows) {
    const after = asObject(row.after);
    const facts = { ...asObject(after.facts as Prisma.JsonValue), ...jsonSubset(values, keys) };
    await c.sharePendingChange.update({
      where: { id: row.id },
      data: { after: { ...after, facts } },
    });
  }
  return rows.length > 0;
}

export async function holdCreate(
  c: DbTransaction,
  input: HoldTarget & { source: SharedRow }
): Promise<void> {
  const itemId = await openItem(c, input);
  const data = {
    kind: "create",
    after: {
      facts: toJsonFact(input.source.facts),
      label: input.source.label,
      zones: toJsonFact(input.source.zones),
    } as Prisma.InputJsonObject,
    senderBefore: Prisma.DbNull,
    held: Prisma.DbNull,
    conflicts: [],
    label: input.label ?? input.source.label,
  };
  await c.sharePendingChange.upsert({
    where: changeKey(itemId, input),
    update: data,
    create: { itemId, entityType: input.entity, entityKey: input.shareKey, ...data },
  });
}

/** The stored source of a pending create, as a row the copy path takes. */
export function pendingSource(row: {
  id: string;
  entityKey: string;
  after: Prisma.JsonValue;
}): SharedRow {
  const after = asObject(row.after);
  return {
    id: `pending:${row.id}`,
    userId: "",
    tripId: null,
    shareKey: row.entityKey,
    facts: revivedRecord(after.facts as Prisma.JsonValue),
    label: typeof after.label === "string" ? after.label : "",
    zones: revivedRecord(after.zones as Prisma.JsonValue) as Record<string, string | null>,
  };
}

/**
 * The entry was deleted or moved out at the sender. A pending create of it is cancelled (true:
 * nothing to tell). With a copy, the item gains a delete — never applied on its own ("Löschen nur
 * melden"); it replaces a pending update, whose values no longer matter.
 */
export async function holdRemoval(
  c: DbTransaction,
  input: HoldTarget & { reason: "deleted" | "movedOut"; hasCopy: boolean }
): Promise<void> {
  if (!input.hasCopy) return;
  const itemId = await openItem(c, input);
  const data = {
    kind: "delete",
    after: { reason: input.reason },
    senderBefore: Prisma.DbNull,
    held: Prisma.DbNull,
    conflicts: [],
    label: input.label,
  };
  await c.sharePendingChange.upsert({
    where: changeKey(itemId, input),
    update: data,
    create: { itemId, entityType: input.entity, entityKey: input.shareKey, ...data },
  });
}

/**
 * A create followed by a delete cancels out: the pending creates of the entry are dropped. The
 * dropped entries are returned, so the delete can still travel on to those who hold a copy.
 */
export async function cancelPendingCreates(
  c: DbTransaction,
  recipient: MemberTrip,
  groupId: string,
  entity: ShareEntity,
  shareKey: string
): Promise<SharedRow[]> {
  const rows = await pendingCreates(c, recipient.userId, groupId, entity, shareKey);
  for (const row of rows) {
    await c.sharePendingChange.delete({ where: { id: row.id } });
    await closeIfEmpty(c, row.itemId);
  }
  return rows.map(pendingSource);
}
