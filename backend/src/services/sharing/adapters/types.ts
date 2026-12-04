import type { DbTransaction } from "../../../db";
import { Prisma } from "../../../prisma";
import type { FactRecord } from "../factValues";

import type { ShareEntity } from "../shareTypes";

export { SHARE_ENTITIES, type ShareEntity } from "../shareTypes";

/**
 * One entry as propagation sees it: who owns it, where it is filed, its key,
 * and its facts — the whitelist columns of `../facts` plus, for the nested
 * types, pseudo-fields standing for what hangs off the row (a stay's house, a
 * cruise's port calls and legs, the entry a stop wraps). Values are raw, as
 * Prisma returned them.
 */
export interface SharedRow {
  id: string;
  userId: string;
  tripId: string | null;
  shareKey: string | null;
  facts: FactRecord;
  /** What the inbox calls the entry: "TP571 FRA → LIS", "Hotel Avenida Palace". */
  label: string;
  /**
   * The zones the entry's time facts are read in, by fact name — what lets
   * the inbox show a changed departure on the place's clock (ADR 0002).
   */
  zones: Record<string, string | null>;
  /**
   * Never keyed on its own: a tour, or a stop that is a roadtrip station or
   * route correction (those travel inside their roadtrip). Already keyed, it is
   * still kept in step.
   */
  excluded?: boolean;
  /**
   * Held back with a business place visit (business/gate.ts): the visit itself while a hold
   * exists, a document or timeline stop filed on a held or unshared business visit. Never
   * created, kept in step, paired, resent or sent across servers while it waits.
   */
  withheld?: boolean;
}

/**
 * Everything propagation needs to know about one type. Each adapter writes
 * only facts (`../facts`) and names `userId` on every row it creates.
 */
export interface EntityAdapter {
  entity: ShareEntity;
  /** The facts compared and carried, pseudo-fields included. */
  fields: readonly string[];
  load(c: DbTransaction, ids: readonly string[]): Promise<SharedRow[]>;
  /**
   * The rows holding `shareKey` on a trip of `groupId` — never by key alone:
   * a key that leaked or collided must not reach a row outside the group.
   */
  copiesOf(c: DbTransaction, shareKey: string, groupId: string): Promise<SharedRow[]>;
  setKey(c: DbTransaction, id: string, key: string | null): Promise<void>;
  /** A new copy of `source` in the recipient's trip; returns its id. */
  createCopy(
    c: DbTransaction,
    source: SharedRow,
    recipientId: string,
    recipientTripId: string
  ): Promise<string>;
  /**
   * Write `values[key]` for every key onto `copy` (the recipient's row).
   * `previous` is what the source held before the change, when known — a
   * pseudo-fact made of several columns writes only the columns that moved.
   */
  apply(
    c: DbTransaction,
    copy: SharedRow,
    values: FactRecord,
    keys: readonly string[],
    previous?: FactRecord
  ): Promise<void>;
  remove(c: DbTransaction, id: string): Promise<void>;
  /**
   * The recipient's own unkeyed rows that ARE this entry — a flight the
   * companion logged themselves — in the adapter's order, possibly none.
   * `copyInto` joins the first one it may take instead of copying, so no
   * statistic counts the journey twice. All of them, not the first: one filed
   * in another share group must not block a valid one. Absent: never joins.
   */
  ownMatches?(
    c: DbTransaction,
    source: SharedRow,
    recipientId: string
  ): Promise<{ id: string; tripId: string | null }[]>;
}

/**
 * Facts → Prisma write data for the plain columns among `keys`. A JSON column
 * set to null is written as SQL NULL (`Prisma.DbNull`), as `jsonForWrite` does.
 */
export function plainData(
  values: FactRecord,
  keys: readonly string[],
  plain: readonly string[],
  json: readonly string[] = []
): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const key of keys) {
    if (!plain.includes(key)) continue;
    data[key] = json.includes(key) && values[key] === null ? Prisma.DbNull : values[key];
  }
  return data;
}

export const joinLabel = (...parts: (string | null | undefined)[]): string =>
  parts
    .filter((p): p is string => typeof p === "string" && p.trim() !== "")
    .join(" ")
    .trim();
