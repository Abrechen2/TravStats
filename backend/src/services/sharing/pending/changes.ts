import type { DbTransaction } from "../../../db";
import type { Prisma } from "../../../prisma";
import { ADAPTERS, type ShareEntity, type SharedRow } from "../adapters";
import { revivedRecord, sameFact, type FactRecord } from "../factValues";
import { groupConflicts, type PairGroup } from "../linkResolve";

/**
 * One pending update row read against the recipient's copy as it is NOW: which facts still
 * differ, grouped the way the link preview groups them (a time with its precision, a line with
 * its source), and per group whether taking it would downgrade the copy (filled → empty,
 * drawn → straight, time → date only) and whether both sides edited it.
 */
export interface PendingGroup {
  /** `<change row id>.<group id>`: what the per-change endpoints take. */
  id: string;
  group: PairGroup;
  downgrade: boolean;
  conflict: boolean;
}

export interface ReadUpdate {
  copy: SharedRow;
  /** The copy with every pending value written over it. */
  merged: FactRecord;
  groups: PendingGroup[];
  /** Derived facts the server computes again; they follow any group that is taken. */
  recomputed: string[];
}

const asObject = (v: Prisma.JsonValue | null | undefined): Prisma.JsonObject =>
  v && typeof v === "object" && !Array.isArray(v) ? v : {};

export async function ownCopyOf(
  c: DbTransaction,
  userId: string,
  groupId: string,
  entity: ShareEntity,
  shareKey: string
): Promise<SharedRow | null> {
  const copies = await ADAPTERS[entity].copiesOf(c, shareKey, groupId);
  return copies.find((r) => r.userId === userId) ?? null;
}

export function readUpdate(
  row: {
    id: string;
    entityType: string;
    after: Prisma.JsonValue;
    held: Prisma.JsonValue | null;
    conflicts: string[];
  },
  copy: SharedRow
): ReadUpdate {
  const entity = row.entityType as ShareEntity;
  const after = revivedRecord(row.after);
  const held = revivedRecord(row.held);
  const heldKeys = new Set(Object.keys(asObject(row.held)));
  const differing = Object.keys(after).filter((k) => !sameFact(copy.facts[k], after[k]));
  const merged = { ...copy.facts, ...after };
  const { groups, recomputed } = groupConflicts(entity, differing, copy.facts, merged);
  // Both edited a fact: it arrived as a conflict, or the copy moved since it arrived.
  const conflictAt = (k: string) =>
    row.conflicts.includes(k) || (heldKeys.has(k) && !sameFact(copy.facts[k], held[k]));
  return {
    copy,
    merged,
    recomputed,
    groups: groups.map((g) => ({
      id: `${row.id}.${g.group.id}`,
      group: g,
      downgrade: g.better === "here",
      conflict: g.facts.some(conflictAt),
    })),
  };
}
