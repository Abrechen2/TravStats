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
import type { Prisma } from "../../prisma";
import { ADAPTERS, type SharedRow } from "./adapters";
import type { ChangeAuthor } from "./federation/outbound";
import { toWireEntries } from "./federation/wire/encode";
import { shareableIdsOnTrip } from "./keyOps";
import { likelyDuplicate } from "./linkDuplicates";
import { isSameEntry } from "./linkMatch";
import type { MemberTrip } from "./members";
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
    (r) => !r.excluded && r.shareKey !== source.shareKey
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
  if (twin.shareKey && twin.shareKey < key) return { kind: "deferred" };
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
