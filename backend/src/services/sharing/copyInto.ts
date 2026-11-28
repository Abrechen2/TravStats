import type { DbTransaction } from "../../db";
import { ADAPTERS, type SharedRow } from "./adapters";
import { DERIVE } from "./deriveCopy";
import { heldKeys, keyedDelegate, keyedIdsOnTrip } from "./keyOps";
import type { ShareEntity } from "./shareTypes";
import { loadVisibleDomains } from "../domainVisibility";

/**
 * The one copy path (spec 2026-10-16, D3). Sharing a trip, propagating a new
 * entry and the ferry backfill all put an entry into another member's
 * account through here:
 *
 * 1. the recipient's own unkeyed row that IS this entry (`adapter.ownMatches`)
 *    takes the key when it is unfiled or already on their trip of the group;
 *    an unfiled one is filed there. Its private fields (their seat, their
 *    notes) stay as they are. A trip delete sets an entry's trip to null, so
 *    such an entry goes back to unfiled — where it came from — and survives;
 * 2. an own match on ANOTHER of the recipient's trips is never taken and
 *    never moved (2026-11-28 incident: an accept moved 25 of a person's
 *    flights into the new trip, and deleting that trip's "copies" deleted
 *    their originals). The owner decision of 2026-10-16 that moved them is
 *    reversed: the entry stays where it is and a copy is created; an accept
 *    that would hit this asks first (409 `SHARE_OFFER_HAS_LIKELY_COPY`).
 *    When every match sits on a trip of another share group, nothing is
 *    copied (a duplicate in that group): `null`, and the caller records
 *    nothing (controller ruling 2026-10-16);
 * 3. otherwise the adapter creates a copy from the facts.
 *
 * Before the rework the share path joined own flights and propagation did
 * not, and each had its own house-reuse code.
 */
export interface Recipient {
  userId: string;
  tripId: string;
}

/** Where a joined own entry was filed before it was moved onto the group trip. */
export interface MovedFrom {
  tripId: string;
  tripName: string;
}

export interface CopyResult {
  id: string;
  joined: boolean;
  /**
   * Never set since 2026-11-28 — an own entry on another trip is no longer moved. Notices
   * written before still carry it, and their undo still moves the entry back.
   */
  movedFrom?: MovedFrom;
  /**
   * Set when the copy was made although the recipient holds the same entry on another trip of
   * theirs: the notice asks "possibly a duplicate" and offers to link the two (or keep both),
   * so the journey is never counted twice without them being told.
   */
  duplicateOf?: DuplicateOf;
}

/** The recipient's own entry on another trip that a fresh copy may duplicate. */
export interface DuplicateOf {
  entryId: string;
  tripId: string;
  tripName: string;
}

interface OwnMatch {
  id: string;
  tripId: string | null;
}

type Decision =
  | { kind: "join"; own: OwnMatch }
  | { kind: "copy"; duplicateOf: DuplicateOf | null }
  | { kind: "skip" };

/**
 * What to do with the recipient's own matches: join one that is unfiled or already on the
 * group trip; skip when every match sits on a trip of another share group; copy otherwise —
 * a match on another trip of theirs stays where it is.
 */
async function decide(
  c: DbTransaction,
  matches: readonly OwnMatch[],
  groupTripId: string
): Promise<Decision> {
  const own = matches.find((m) => !m.tripId || m.tripId === groupTripId);
  if (own) return { kind: "join", own };
  const elsewhere = [...new Set(matches.map((m) => m.tripId as string))];
  const ungrouped = await c.trip.findMany({
    where: { id: { in: elsewhere }, shareGroupId: null },
    select: { id: true, name: true },
  });
  if (ungrouped.length === 0) return { kind: "skip" };
  const trip = ungrouped[0];
  const match = matches.find((m) => m.tripId === trip.id) as OwnMatch;
  return {
    kind: "copy",
    duplicateOf: { entryId: match.id, tripId: trip.id, tripName: trip.name },
  };
}

export async function copyInto(
  c: DbTransaction,
  entity: ShareEntity,
  source: SharedRow,
  recipient: Recipient
): Promise<CopyResult | null> {
  // A recipient who cannot see tours (the domain is off for them, or the instance's beta switch
  // is) is not handed one: nothing is copied and the caller records nothing, as for an own entry
  // in another group. A later share of the trip brings it once they can see tours.
  if (entity === "tour" && !(await loadVisibleDomains(recipient.userId)).includes("tour")) {
    return null;
  }
  const adapter = ADAPTERS[entity];
  const matches = adapter.ownMatches ? await adapter.ownMatches(c, source, recipient.userId) : [];
  const pick = matches.length > 0 ? await decide(c, matches, recipient.tripId) : null;
  if (pick?.kind === "skip") return null;
  if (pick?.kind === "join") {
    await keyedDelegate(c, entity).update({
      where: { id: pick.own.id },
      data: { shareKey: source.shareKey, tripId: recipient.tripId },
    });
    return { id: pick.own.id, joined: true };
  }
  const id = await adapter.createCopy(c, source, recipient.userId, recipient.tripId);
  await DERIVE[entity](c, id, recipient.userId);
  const duplicateOf = pick?.kind === "copy" ? pick.duplicateOf : null;
  return duplicateOf ? { id, joined: false, duplicateOf } : { id, joined: false };
}

/** The notice fields that say the entry was joined, moved from where, or may be a duplicate. */
export const joinedMeta = (copy: CopyResult) => ({
  ...(copy.joined ? { joined: true } : {}),
  ...(copy.movedFrom ? { movedFrom: { ...copy.movedFrom } } : {}),
  ...(copy.duplicateOf ? { possibleDuplicate: { ...copy.duplicateOf } } : {}),
});

export interface CopiedEntry extends CopyResult {
  source: SharedRow;
}

/** The owner trip's keyed entries of one type that the recipient does not hold yet, copied. */
export async function copyMissing(
  c: DbTransaction,
  entity: ShareEntity,
  owner: Recipient,
  recipient: Recipient
): Promise<CopiedEntry[]> {
  const ids = await keyedIdsOnTrip(c, entity, owner.userId, owner.tripId);
  const sources = await ADAPTERS[entity].load(c, ids);
  const have = await heldKeys(
    c,
    entity,
    recipient.userId,
    recipient.tripId,
    sources.flatMap((s) => (s.shareKey ? [s.shareKey] : []))
  );
  const out: CopiedEntry[] = [];
  for (const source of sources) {
    if (!source.shareKey || have.has(source.shareKey)) continue;
    const copy = await copyInto(c, entity, source, recipient);
    if (copy) out.push({ source, ...copy });
  }
  return out;
}
