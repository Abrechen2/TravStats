import type { DbTransaction } from "../../db";
import { ADAPTERS, type SharedRow } from "./adapters";
import { DERIVE } from "./deriveCopy";
import { changedKeys, sameFact, type FactRecord } from "./factValues";
import { betterSide, groupOf } from "./linkResolve";
import type { MemberTrip } from "./members";
import { holdsChanges } from "./pending/mode";
import { holdUpdate } from "./pending/record";
import { asPropagation } from "./propagationGuard";
import type { ShareEntity } from "./shareTypes";

/**
 * Linking a possible duplicate (or keeping a twin) writes only what the reader has SEEN: their copy,
 * or the entry the twin notice stored. That may be the entry on the notice's day — a status
 * `scheduled` written then — so two guards hold (security review 2026-11-29):
 *
 * - a seen value never overwrites a better one the reader holds (`seenKeys`, the link's quality
 *   rule): a stale snapshot cannot downgrade their row;
 * - what the sender changed since arrives through the normal flow (`settleFresher`): held for
 *   confirmation in confirm mode, written in auto mode only where the reader's row still holds
 *   the seen value. The sender's live row is read only when it is verifiably the notice's sender.
 */

/** The sender's live row: the notice's actor's own row under `key` in the group, else null. */
export async function verifiedSource(
  tx: DbTransaction,
  entity: ShareEntity,
  groupId: string | null,
  key: string | null,
  readerId: string,
  notice: { actorId?: string | null }
): Promise<SharedRow | null> {
  const actor = notice.actorId;
  if (!groupId || !key || !actor || actor === readerId) return null;
  const rows = await ADAPTERS[entity].copiesOf(tx, key, groupId);
  return rows.find((r) => r.userId === actor && !r.excluded) ?? null;
}

/** The seen facts that may be written onto the reader's row: none that would downgrade it. */
export function seenKeys(entity: ShareEntity, own: FactRecord, seen: FactRecord): string[] {
  return changedKeys(own, seen, Object.keys(seen)).filter(
    (k) => betterSide(groupOf(entity, k), own, seen) !== "here"
  );
}

/**
 * What the sender holds now beyond what the reader saw, through the normal flow. `written` is the
 * reader's row as the link wrote it (before re-derivation), what an own edit is told apart by.
 */
export async function settleFresher(
  tx: DbTransaction,
  input: {
    entity: ShareEntity;
    rowId: string;
    written: FactRecord;
    seen: FactRecord;
    source: SharedRow;
    reader: MemberTrip;
    groupId: string;
    shareKey: string;
  }
): Promise<void> {
  const { entity, seen, source, written } = input;
  const adapter = ADAPTERS[entity];
  const fresh = changedKeys(seen, source.facts, adapter.fields);
  if (fresh.length === 0) return;
  const [row] = await adapter.load(tx, [input.rowId]);
  if (!row) return;
  const edited = (k: string) => !sameFact(written[k], seen[k]);
  if (await holdsChanges(tx, input.reader.userId)) {
    await holdUpdate(tx, {
      recipient: input.reader,
      groupId: input.groupId,
      author: { kind: "user", id: source.userId },
      entity,
      shareKey: input.shareKey,
      label: source.label,
      copy: row,
      values: source.facts,
      keys: fresh,
      senderBefore: seen,
      conflicts: fresh.filter(edited),
    });
    return;
  }
  const keys = fresh.filter((k) => !edited(k));
  if (keys.length === 0) return;
  await asPropagation(async () => {
    await adapter.apply(tx, row, source.facts, keys, row.facts);
    await DERIVE[entity](tx, row.id, input.reader.userId);
  });
}
