/**
 * Who brought an entry into a share group, for a resync (rc.52 security review): a resent entry
 * reaches only the people its author's consents reach, exactly as when it first spread
 * (`propagate.ts` `reachedHere`). The answer is the record (`entryAuthors.ts`), never the account
 * that happens to hold the row: an entry with no record has no author anyone can vouch for and is
 * withheld (fail closed).
 */
import type { DbTransaction } from "../../db";
import { LOCAL_AUTHOR } from "./federation/entryAuthors";
import type { ChangeAuthor } from "./federation/outbound";
import { mayReach } from "./federation/roster";
import { userRef } from "./federation/rosterRef";
import { receivingMembers, type MemberTrip } from "./members";

/** The recorded author of `shareKey` in `groupId`: an account here, a person on the roster, or null. */
export async function recordedAuthor(
  tx: DbTransaction,
  groupId: string,
  shareKey: string
): Promise<ChangeAuthor | null> {
  const record = await tx.tripShareEntryAuthor.findUnique({
    where: { groupId_shareKey: { groupId, shareKey } },
  });
  if (!record) return null;
  if (record.authorRef.startsWith(LOCAL_AUTHOR))
    return { kind: "user", id: record.authorRef.slice(LOCAL_AUTHOR.length) };
  const group = await tx.tripShareGroup.findUnique({
    where: { id: groupId },
    select: { federatedRef: true },
  });
  if (!group?.federatedRef) return null;
  const trips = await tx.trip.findMany({
    where: { shareGroupId: groupId },
    select: { userId: true },
  });
  const local = trips.find(
    (t) => userRef(group.federatedRef as string, t.userId) === record.authorRef
  );
  if (local) return { kind: "user", id: local.userId };
  const entry = await tx.tripShareRosterEntry.findUnique({
    where: { groupId_ref: { groupId, ref: record.authorRef } },
  });
  if (!entry) return null;
  return {
    kind: "remote",
    pairingId: null,
    displayName: entry.displayName,
    origin: entry.origin,
    ref: record.authorRef,
  };
}

/**
 * Whether `to` may receive an entry by `author` on this server: the author themselves, a member the
 * author's consents reach, or — for a person on another server — a member who said yes to them.
 */
export async function mayReceive(
  tx: DbTransaction,
  groupId: string,
  author: ChangeAuthor,
  to: MemberTrip
): Promise<boolean> {
  if (author.kind === "remote") return mayReach(tx, groupId, to.userId, author);
  if (author.id === to.userId) return true;
  return (await receivingMembers(tx, groupId, author.id)).some((m) => m.id === to.id);
}
