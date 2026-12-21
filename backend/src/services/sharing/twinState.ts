/**
 * What the inbox needs to know about an open twin notice (forgejo#453), read from the notice and
 * the reader's own row — never stored, so it cannot go stale:
 * - `waitingForPeer`: the reader's row holds the smaller key, so only the OTHER side can link
 *   (`keepsItsKey`, the comparison `resolveTwin` refuses on);
 * - `identical`: the reader's row and the incoming entry are the same entry by the link's own rule
 *   (`isSameEntry`: a visit is the same place by name on the same day), the one the bulk answer
 *   merges without asking one by one;
 * - the entry's name, which notices written before the fix carry as "".
 */
import type { DbTransaction } from "../../db";
import type { Prisma } from "../../prisma";
import { shareEntityTypeSchema } from "../../schemas/sharing";
import { ADAPTERS } from "./adapters";
import { fromWireEntries } from "./federation/wire/decode";
import { wireEntrySchema, type WireEntry } from "./federation/wire/shapes";
import { keyedDelegate } from "./keyOps";
import { isSameEntry } from "./linkMatch";
import { keepsItsKey } from "./resyncTwins";
import type { ShareEntity } from "./shareTypes";

export interface TwinState {
  waitingForPeer: boolean;
  identical: boolean;
}

export interface TwinCandidate {
  id: string;
  kind: string;
  entityType: string | null;
  entityKey: string | null;
  undoneAt: Date | null;
  after: Prisma.JsonValue;
}

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null;

/** An open twin notice: a resync's proposal nobody has answered. */
export function openTwin(n: TwinCandidate): { entryId: string } | null {
  if (n.kind !== "created" || n.undoneAt || !n.entityKey) return null;
  const dup = asObj(asObj(n.after)?.possibleDuplicate);
  if (!dup || dup.twin !== true || dup.resolved || typeof dup.entryId !== "string") return null;
  return { entryId: dup.entryId };
}

/** The name an entry notice shows: the stored label, else the name inside the stored source. */
export function noticeLabel(after: Prisma.JsonValue | null): string {
  const a = asObj(after);
  if (!a) return "";
  if (typeof a.label === "string" && a.label.trim() !== "") return a.label;
  const facts = asObj(asObj(a.twinSource)?.facts);
  for (const part of ["place", "lodging"]) {
    const name = asObj(facts?.[part])?.name;
    if (typeof name === "string" && name.trim() !== "") return name;
  }
  return "";
}

/** `after` with the label filled in, when a twin notice lacks one. */
export function withLabel(after: Prisma.JsonValue): Prisma.JsonValue {
  const a = asObj(after);
  if (!a || !asObj(a.twinSource)) return after;
  const label = noticeLabel(after);
  return label === a.label ? after : ({ ...a, label } as Prisma.JsonObject);
}

/** The state of every open twin notice among `notices`, one batch of reads per entity type. */
export async function twinStates(
  c: DbTransaction,
  userId: string,
  notices: readonly TwinCandidate[]
): Promise<Map<string, TwinState>> {
  const out = new Map<string, TwinState>();
  const byEntity = new Map<ShareEntity, { n: TwinCandidate; entryId: string }[]>();
  for (const n of notices) {
    const open = openTwin(n);
    const entity = shareEntityTypeSchema.safeParse(n.entityType);
    if (!open || !entity.success || entity.data === "trip") continue;
    const list = byEntity.get(entity.data) ?? [];
    list.push({ n, entryId: open.entryId });
    byEntity.set(entity.data, list);
  }
  for (const [entity, items] of byEntity) {
    const owned = await keyedDelegate(c, entity).findMany({
      where: { id: { in: items.map((i) => i.entryId) }, ...(entity === "stop" ? {} : { userId }) },
      select: { id: true, shareKey: true },
    });
    const keyOf = new Map(owned.map((o) => [o.id, o.shareKey]));
    const rows = await ADAPTERS[entity].load(c, [...keyOf.keys()]);
    const rowOf = new Map(rows.map((r) => [r.id, r]));
    const stored = items.map((i) => ({
      i,
      wire: wireEntrySchema.safeParse(asObj(i.n.after)?.twinSource),
    }));
    const decoded = await fromWireEntries(
      c,
      stored.flatMap((s) => (s.wire.success ? [s.wire.data as WireEntry] : []))
    );
    let next = 0;
    for (const { i, wire } of stored) {
      const incoming = wire.success ? decoded[next++]?.row : undefined;
      const own = rowOf.get(i.entryId);
      out.set(i.n.id, {
        waitingForPeer:
          keyOf.has(i.entryId) &&
          keepsItsKey(keyOf.get(i.entryId) ?? null, i.n.entityKey as string),
        identical: !!incoming && !!own && isSameEntry(entity, incoming.facts, own.facts),
      });
    }
  }
  return out;
}
