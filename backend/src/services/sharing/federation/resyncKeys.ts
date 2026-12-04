/**
 * Resync of a linked trip across servers (rc.52): each side lists the share keys its person holds
 * in the group (`share-keys`, paged), and an entry whose copy is missing on the other side is sent
 * again as an `entry-create` marked `resend` — through the outbox and the receiver's one receive
 * path (`applyEntryCreate`), which skips a key it holds and proposes linking a twin instead of
 * copying it (`resyncTwins.ts`). What this side lacks it asks for (`share-resend`): the other side
 * queues those entries the same way.
 *
 * Why it exists: linking an existing trip (forgejo#440) creates nothing — an entry only the home
 * held is remembered as `skip` and never copied, also not on a later `entries` — so a timeline stop
 * (which the other side never had) or a stay entered on one side only never crossed. A resend is
 * the person's explicit "Fehlende Einträge nachholen", so the skip list does not hold it back.
 *
 * Both reads answer only for a membership that takes messages and a consent that holds; anything
 * else is `notMember`, the same for "no such group" and "not yours".
 */
import { typeAllowedToRemote } from "../typePrefs";
import { prisma, type DbTransaction } from "../../../db";
import type { Prisma } from "../../../prisma";
import logger from "../../../utils/logger";
import { exchange } from "../../federation/security";
import {
  MAX_RESEND_KEYS,
  MAX_SHARE_KEYS_PAGES,
  SHARE_KEYS_PAGE,
  shareKeysReplySchema,
  shareResendReplySchema,
  type ShareKeyRef,
  type ShareKeysReply,
  type ShareKeysRequest,
  type ShareResendReply,
  type ShareResendRequest,
} from "../../../schemas/tripSharePeerResync";
import { ADAPTERS } from "../adapters";
import { keyedDelegate, keyedRowsOnTrip } from "../keyOps";
import { acceptedParties, receivingRemotes, type RemoteMemberRef } from "../members";
import { recordedAuthor } from "../resyncAuthor";
import { SHARE_ENTITIES, type ShareEntity } from "../shareTypes";
import { kickDelivery } from "./deliveryKick";
import { wireActor, type ChangeAuthor } from "./outbound";
import { addressed, requireReceiving } from "./peerMember";
import { GroupRejection } from "./streams";
import { SHARE_KEYS_TRANSPORT, SHARE_RESEND_TRANSPORT, messageHeader } from "./transport";
import { toWireEntries } from "./wire/encode";

const KEYS_NOT_MEMBER: ShareKeysReply = { kind: "share-keys-reply", status: "notMember" };
const RESEND_NOT_MEMBER: ShareResendReply = { kind: "share-resend-reply", status: "notMember" };

/** Every keyed, shareable entry on `userId`'s trip, in registry order, oldest id first. */
export async function tripKeyRefs(
  tx: DbTransaction,
  userId: string,
  tripId: string
): Promise<(ShareKeyRef & { id: string })[]> {
  const out: (ShareKeyRef & { id: string })[] = [];
  for (const entity of SHARE_ENTITIES) {
    for (const row of await keyedRowsOnTrip(tx, entity, userId, tripId))
      out.push({ entity, shareKey: row.shareKey, id: row.id });
  }
  return out;
}

/** The pairing, its member row and the person's trip — or null for anything not answerable. */
export async function answerable(
  tx: DbTransaction,
  origin: string,
  body: { groupRef: string; from: string; to: string }
) {
  try {
    const { group, pairing, member } = await addressed(tx, origin, body);
    requireReceiving(member);
    const consenting = await acceptedParties(tx, { kind: "user", id: pairing.userId }, [
      { kind: "remote", id: pairing.id },
    ]);
    if (consenting.size === 0) return null;
    const trip = await tx.trip.findFirst({
      where: { userId: pairing.userId, shareGroupId: group.id },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (!trip || !member) return null;
    return { group, pairing, member, trip };
  } catch (error) {
    if (error instanceof GroupRejection) return null;
    throw error;
  }
}

/** Serve: one page of the share keys the person here holds in the group. */
export async function serveShareKeys(
  origin: string,
  body: ShareKeysRequest
): Promise<ShareKeysReply> {
  return prisma.$transaction(async (tx) => {
    const found = await answerable(tx, origin, body);
    if (!found) return KEYS_NOT_MEMBER;
    const all = await tripKeyRefs(tx, found.pairing.userId, found.trip.id);
    const start = body.page * SHARE_KEYS_PAGE;
    const more = all.length > start + SHARE_KEYS_PAGE && body.page + 1 < MAX_SHARE_KEYS_PAGES;
    return {
      kind: "share-keys-reply",
      status: "ok",
      keys: all
        .slice(start, start + SHARE_KEYS_PAGE)
        .map(({ entity, shareKey }) => ({ entity, shareKey })),
      next: more ? body.page + 1 : null,
      total: all.length,
    };
  });
}

/**
 * Who a resent entry is by, and whether it may go to `member` at all — the record decides
 * (`recordedAuthor`), never the account that holds the row:
 * - on a spoke, only what the person here brought in themselves is sent (the home reads any spoke
 *   message as the pairing's own, so a foreign entry sent up would be credited to them);
 * - at the home, an entry by the person, or by another account here whose consents reach that
 *   member, or by someone on the roster — whom the receiver's own roster gate then checks, as for
 *   every relayed change.
 * No record, or a gate that does not pass: withheld (fail closed).
 */
async function resendAuthor(
  tx: DbTransaction,
  group: { id: string; homeOrigin: string | null },
  personId: string,
  member: Pick<RemoteMemberRef, "id">,
  shareKey: string
): Promise<ChangeAuthor | null> {
  const author = await recordedAuthor(tx, group.id, shareKey);
  if (!author) return null;
  if (author.kind === "user" && author.id === personId) return author;
  if (group.homeOrigin) return null;
  if (author.kind === "remote") return author;
  const reaches = await receivingRemotes(tx, group.id, author.id, { queueable: true });
  return reaches.some((r) => r.id === member.id) ? author : null;
}

/**
 * Queue `rows` (entries on the person's trip) again for ONE remote member, as `entry-create`
 * marked `resend`. Returns how many were queued and how many were held back for want of an author.
 */
export async function queueResend(
  tx: DbTransaction,
  member: Pick<RemoteMemberRef, "id" | "origin" | "channel" | "localChannel">,
  groupId: string,
  personId: string,
  refs: readonly { entity: ShareEntity; id: string }[]
): Promise<{ queued: number; withheld: number }> {
  const group = await tx.tripShareGroup.findUnique({
    where: { id: groupId },
    select: { id: true, federatedRef: true, homeOrigin: true },
  });
  if (!group?.federatedRef) return { queued: 0, withheld: refs.length };
  let queued = 0;
  let withheld = 0;
  const pairing = await tx.tripShareRemoteMember.findUnique({
    where: { id: member.id },
    select: { remoteId: true },
  });
  for (const entity of SHARE_ENTITIES) {
    const ids = refs.filter((r) => r.entity === entity).map((r) => r.id);
    if (ids.length === 0) continue;
    // A type switched off for this pairing ("Orte teilen", 2026-11-29) is counted as withheld.
    if (!pairing || !(await typeAllowedToRemote(tx, entity, personId, pairing.remoteId))) {
      withheld += ids.length;
      continue;
    }
    const rows = (await ADAPTERS[entity].load(tx, ids)).filter(
      (r) => r.shareKey && !r.excluded && !r.withheld
    );
    withheld += ids.length - rows.length;
    for (const row of rows) {
      const author = await resendAuthor(tx, group, personId, member, row.shareKey as string);
      const [entry] = author ? await toWireEntries(tx, entity, [row]) : [];
      if (!author || !entry) {
        withheld += 1;
        continue;
      }
      await tx.tripShareOutbox.create({
        data: {
          groupId,
          memberId: member.id,
          peerOrigin: member.origin,
          kind: "entry-create",
          label: row.label || null,
          payload: {
            entry,
            resend: true,
            from: member.localChannel,
            to: member.channel,
            actor: await wireActor(tx, author, group),
          } as unknown as Prisma.InputJsonValue,
        },
      });
      queued += 1;
    }
  }
  if (queued > 0) kickDelivery();
  return { queued, withheld };
}

/** Serve: send the named entries the person here holds again to the asking member. */
export async function serveShareResend(
  origin: string,
  body: ShareResendRequest
): Promise<ShareResendReply> {
  const reply = await prisma.$transaction(async (tx) => {
    const found = await answerable(tx, origin, body);
    if (!found) return RESEND_NOT_MEMBER;
    const { pairing, member, trip, group } = found;
    const refs: { entity: ShareEntity; id: string }[] = [];
    for (const entity of SHARE_ENTITIES) {
      const keys = body.keys.filter((k) => k.entity === entity).map((k) => k.shareKey);
      if (keys.length === 0) continue;
      const held = await keyedDelegate(tx, entity).findMany({
        where: {
          tripId: trip.id,
          shareKey: { in: keys },
          ...(entity === "stop" ? {} : { userId: pairing.userId }),
        },
        select: { id: true, shareKey: true },
      });
      refs.push(...held.map((r) => ({ entity, id: r.id })));
    }
    const done = await queueResend(
      tx,
      { id: member.id, origin, channel: pairing.channel, localChannel: pairing.localChannel },
      group.id,
      pairing.userId,
      refs
    );
    return {
      kind: "share-resend-reply" as const,
      status: "ok" as const,
      queued: done.queued,
      withheld: done.withheld + (body.keys.length - refs.length),
    };
  });
  if (reply.status === "ok")
    logger.info(
      { operation: "trip_share_resend_served", origin, queued: reply.queued },
      "Entries were queued again for a resync"
    );
  return reply;
}

/** The pairing as a client sees it: the group's ref and both channels. */
export interface PeerAddress {
  origin: string;
  groupRef: string;
  /** This server's channel for the person (`localChannel`), then the other side's. */
  from: string;
  to: string;
}

/** Client: every share key the other member holds in the group; null when they answer notMember. */
export async function fetchShareKeys(peer: PeerAddress): Promise<ShareKeyRef[] | null> {
  const out: ShareKeyRef[] = [];
  let page: number | null = 0;
  let total = 0;
  while (page !== null) {
    const reply = shareKeysReplySchema.parse(
      await exchange(
        peer.origin,
        {
          kind: "share-keys",
          ...messageHeader(),
          groupRef: peer.groupRef,
          from: peer.from,
          to: peer.to,
          page,
        },
        SHARE_KEYS_TRANSPORT
      )
    );
    if (reply.status === "notMember") return null;
    out.push(...reply.keys);
    total = reply.total;
    // A page that does not move forward would never end.
    if (reply.next !== null && reply.next <= page) throw new Error("share-keys did not advance");
    page = reply.next;
  }
  // Fewer keys than the other side holds (past the page cap, or the trip moved between pages):
  // comparing a partial list would send entries the other side has. Refused, never half-done.
  if (out.length !== total) throw new Error(`share-keys returned ${out.length} of ${total} keys`);
  return out;
}

/** Client: ask the other member's server to send `keys` again; the number it queued. */
export async function requestResend(
  peer: PeerAddress,
  keys: readonly ShareKeyRef[]
): Promise<{ queued: number; withheld: number } | null> {
  let queued = 0;
  let withheld = 0;
  for (let i = 0; i < keys.length; i += MAX_RESEND_KEYS) {
    const reply = shareResendReplySchema.parse(
      await exchange(
        peer.origin,
        {
          kind: "share-resend",
          ...messageHeader(),
          groupRef: peer.groupRef,
          from: peer.from,
          to: peer.to,
          keys: keys.slice(i, i + MAX_RESEND_KEYS),
        },
        SHARE_RESEND_TRANSPORT
      )
    );
    if (reply.status === "notMember") return null;
    queued += reply.queued;
    withheld += reply.withheld;
  }
  return { queued, withheld };
}
