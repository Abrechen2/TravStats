/**
 * "Fehlende Einträge nachholen" (rc.52, linked trips): an entry of a shared trip that carries a
 * share key on one side and has no copy on the other is sent again — never duplicated.
 *
 * Found on real data (2026-11-28, fifty linked trips across two servers): not one timeline stop had
 * ever crossed, and a few stays and rail legs were missing in one direction. Linking an existing
 * trip (forgejo#440) creates nothing — an entry only one side holds stays out (`offer.linked.skip`
 * across servers, unticked `add` locally) — and nothing ever repaired it afterwards.
 *
 * Per linked trip, for the caller:
 * - on this server, every member trip of the group the caller's consents reach receives the
 *   caller's keyed entries it lacks, and the caller's trip receives theirs where their consents
 *   reach the caller — through the one copy path (`copyInto`: an own unkeyed match is joined);
 * - across servers, both sides' keys are compared (`share-keys`); what the other side lacks is
 *   queued as `entry-create` marked `resend`, what this side lacks is asked for (`share-resend`).
 * A key the receiver holds is skipped (so a second resync is a no-op), and an entry the receiver
 * holds under another key, or none, is proposed for linking instead of copied (`resyncTwins.ts`).
 */
import { prisma, type DbTransaction } from "../../db";
import { AppError } from "../../middleware/errorHandler";
import logger from "../../utils/logger";
import { restatusTrips } from "../trip/restatusTrips";
import { ADAPTERS } from "./adapters";
import { copyInto, joinedMeta } from "./copyInto";
import { requireTripFederation } from "./federation/access";
import { peerSupports } from "./federation/peerFeatures";
import {
  fetchShareKeys,
  queueResend,
  requestResend,
  tripKeyRefs,
  type PeerAddress,
} from "./federation/resyncKeys";
import { assignKeysFor, heldKeys, keyedRowsOnTrip } from "./keyOps";
import { recordEntryAuthor } from "./federation/entryAuthors";
import { receivingRemotes, type MemberTrip } from "./members";
import { mayReceive, recordedAuthor } from "./resyncAuthor";
import { typeAllowed } from "./typePrefs";
import { SHARE_TX_TIMEOUT_MS, noticeMeta, recordEntryNotice } from "./propagate";
import { proposeTwin } from "./resyncTwins";
import { rememberRequested } from "./federation/resendRequests";
import { holdsChanges } from "./pending/mode";
import { cancelPendingCreates, holdCreate } from "./pending/record";
import { SHARE_ENTITIES, type ShareEntity } from "./shareTypes";
import type { ShareKeyRef } from "../../schemas/tripSharePeerResync";

export type RemoteResyncStatus = "ok" | "unsupported" | "notMember" | "unreachable";

export interface RemoteResync {
  origin: string;
  displayName: string;
  status: RemoteResyncStatus;
  /** Entries of this side queued for the other server. */
  sent: number;
  /** Entries the other server queued for this side. */
  requested: number;
  /** Entries not sent: not held, or brought in by someone the receiver may not receive from. */
  withheld: number;
}

export interface ResyncResult {
  tripId: string;
  /** Copies made on this server (in the caller's trip or a local member's). */
  copied: number;
  /** Twins proposed for linking instead of copied. */
  proposed: number;
  /** Entries on this server not copied: no recorded author, or the author's consent does not reach. */
  withheld: number;
  /** Entries held for another local member's confirmation (they did not ask for this resync). */
  held: number;
  remote: RemoteResync[];
}

interface LocalTally {
  copied: number;
  proposed: number;
  withheld: number;
  /** Entries held as pending creates for a member in confirm mode who did not ask for the resync. */
  held: number;
}

/**
 * Copy into `to` the keyed entries of `from` it lacks, in registry order (stops last: they resolve
 * what they wrap by key). Each entry goes only where its recorded author's consents reach
 * (`mayReceive`), named on the notice as that author; an entry nobody is recorded for is withheld.
 *
 * Who asked decides confirm mode (owner, 2026-11-28): the caller asked for their own trip, so what
 * reaches `to` when `to` is the caller is copied directly. What reaches another member because the
 * caller started a resync is an incoming create like any other — held as a pending change when
 * that member confirms changes first (`holdsChanges`).
 */
async function copyMissingInto(
  tx: DbTransaction,
  groupId: string,
  from: MemberTrip,
  to: MemberTrip,
  callerId: string
): Promise<LocalTally> {
  const tally: LocalTally = { copied: 0, proposed: 0, withheld: 0, held: 0 };
  const holds = to.userId !== callerId && (await holdsChanges(tx, to.userId));
  for (const entity of SHARE_ENTITIES) {
    const rows = await keyedRowsOnTrip(tx, entity, from.userId, from.id);
    if (rows.length === 0) continue;
    const held = await heldKeys(
      tx,
      entity,
      to.userId,
      to.id,
      rows.map((r) => r.shareKey)
    );
    const missing = rows.filter((r) => !held.has(r.shareKey)).map((r) => r.id);
    if (missing.length === 0) continue;
    const sources = (await ADAPTERS[entity].load(tx, missing)).filter(
      (s) => s.shareKey && !s.excluded && !s.withheld
    );
    for (const source of sources) {
      const author = await recordedAuthor(tx, groupId, source.shareKey as string);
      if (
        !author ||
        !(await mayReceive(tx, groupId, author, to)) ||
        // A type switched off between the two ("Orte teilen", 2026-11-29): withheld too.
        !(await typeAllowed(tx, entity, author, to.userId))
      ) {
        tally.withheld += 1;
        continue;
      }
      const twin = await proposeTwin(tx, entity, source, to, groupId, author);
      if (twin.kind === "proposed") tally.proposed += 1;
      if (twin.kind !== "none") continue;
      // A document always waits for confirmation: its bytes come then (2026-11-29).
      if (holds || entity === "document") {
        await holdCreate(tx, {
          recipient: to,
          groupId,
          author,
          entity,
          shareKey: source.shareKey as string,
          label: source.label,
          source,
        });
        tally.held += 1;
        continue;
      }
      const copy = await copyInto(tx, entity, source, { userId: to.userId, tripId: to.id });
      if (!copy) continue;
      // Applied directly: a create of it still waiting for `to` is settled by this copy.
      await cancelPendingCreates(tx, to, groupId, entity, source.shareKey as string);
      await recordEntryNotice(tx, {
        recipient: to,
        groupId,
        ...(author.kind === "user" ? { actorId: author.id } : { author }),
        kind: "created",
        entity,
        shareKey: source.shareKey as string,
        after: { ...noticeMeta(source, to, copy.id), ...joinedMeta(copy), resynced: true },
      });
      tally.copied += 1;
    }
  }
  if (tally.copied > 0) await restatusTrips([to.id], tx);
  return tally;
}

/** Types that became shareable after trips were linked: place visits (2026-11-29). */
const NEWLY_SHAREABLE: readonly ShareEntity[] = ["placeVisit"];

/**
 * Entries of a newly shareable type that a linked trip already held are unkeyed: no share ever
 * saw them. A resync keys them on the side that holds them, as that person's own (they are on
 * their own trip), and the copy step below brings them over — held for the receiver's
 * confirmation in confirm mode, as any one-sided entry.
 */
async function keyNewlyShareable(tx: DbTransaction, groupId: string, trip: MemberTrip) {
  for (const entity of NEWLY_SHAREABLE)
    for (const key of await assignKeysFor(tx, entity, trip.userId, trip.id))
      await recordEntryAuthor(tx, groupId, key, { kind: "user", id: trip.userId });
}

/**
 * This server's half: between the caller's trip and every other local trip of the group, both
 * ways. Who may receive what is decided per entry by its author (`copyMissingInto`), not by who
 * holds it or who asked.
 */
async function resyncLocal(tx: DbTransaction, userId: string, me: MemberTrip, groupId: string) {
  const total: LocalTally = { copied: 0, proposed: 0, withheld: 0, held: 0 };
  const add = (t: LocalTally) => {
    total.copied += t.copied;
    total.proposed += t.proposed;
    total.withheld += t.withheld;
    total.held += t.held;
  };
  const others = await tx.trip.findMany({
    where: { shareGroupId: groupId, NOT: { userId }, user: { isActive: true } },
    select: { id: true, userId: true },
    orderBy: { createdAt: "asc" },
  });
  for (const trip of [me, ...others]) await keyNewlyShareable(tx, groupId, trip);
  for (const other of others) {
    add(await copyMissingInto(tx, groupId, me, other, userId));
    add(await copyMissingInto(tx, groupId, other, me, userId));
  }
  return total;
}

const refKey = (r: { entity: ShareEntity; shareKey: string }) => `${r.entity}:${r.shareKey}`;

/** The other side's keys this side lacks (by the receive path's own `heldKeys`). */
async function lackingHere(
  userId: string,
  tripId: string,
  theirs: readonly ShareKeyRef[]
): Promise<ShareKeyRef[]> {
  const out: ShareKeyRef[] = [];
  for (const entity of SHARE_ENTITIES) {
    const keys = theirs.filter((k) => k.entity === entity).map((k) => k.shareKey);
    if (keys.length === 0) continue;
    const held = await prisma.$transaction((tx) => heldKeys(tx, entity, userId, tripId, keys));
    out.push(...keys.filter((k) => !held.has(k)).map((shareKey) => ({ entity, shareKey })));
  }
  return out;
}

/** The other server's half, for one remote member the caller's consents reach. */
async function resyncRemote(
  userId: string,
  tripId: string,
  groupId: string,
  groupRef: string,
  member: Awaited<ReturnType<typeof receivingRemotes>>[number]
): Promise<RemoteResync> {
  const account = await prisma.remoteShareAccount.findUnique({
    where: { id: member.remoteId },
    select: { displayName: true },
  });
  const out: RemoteResync = {
    origin: member.origin,
    displayName: account?.displayName ?? member.origin,
    status: "ok",
    sent: 0,
    requested: 0,
    withheld: 0,
  };
  const peer: PeerAddress = {
    origin: member.origin,
    groupRef,
    from: member.localChannel,
    to: member.channel,
  };
  try {
    if (!(await peerSupports(member.origin, "share-resync")))
      return { ...out, status: "unsupported" };
    const theirs = await fetchShareKeys(peer);
    if (!theirs) return { ...out, status: "notMember" };
    const there = new Set(theirs.map(refKey));
    const mine = await prisma.$transaction((tx) => tripKeyRefs(tx, userId, tripId));
    const push = mine.filter((r) => !there.has(refKey(r)));
    if (push.length > 0) {
      const queued = await prisma.$transaction(
        (tx) => queueResend(tx, member, groupId, userId, push),
        { timeout: SHARE_TX_TIMEOUT_MS }
      );
      out.sent = queued.queued;
      out.withheld += queued.withheld;
    }
    const pull = await lackingHere(userId, tripId, theirs);
    if (pull.length > 0) {
      // Asked by the person here: what comes back is applied, not held (`resendRequests.ts`).
      rememberRequested(member.origin, userId, tripId, pull);
      const asked = await requestResend(peer, pull);
      if (!asked) return { ...out, status: "notMember" };
      out.requested = asked.queued;
      out.withheld += asked.withheld;
    }
    return out;
  } catch (error) {
    logger.warn(
      {
        operation: "trip_share_resync_remote_failed",
        origin: member.origin,
        error: error instanceof Error ? error.message : String(error),
      },
      "A resync could not reach the other server"
    );
    return { ...out, status: "unreachable" };
  }
}

/** Resync one of the caller's own trips that is in a share group. */
export async function resyncLinkedTrip(userId: string, tripId: string): Promise<ResyncResult> {
  const trip = await prisma.trip.findFirst({
    where: { id: tripId, userId },
    select: { id: true, shareGroupId: true },
  });
  if (!trip) throw new AppError("Trip not found", 404, "TRIP_NOT_FOUND");
  if (!trip.shareGroupId)
    throw new AppError("This trip is not shared", 409, "SHARE_TRIP_NOT_SHARED");
  const groupId = trip.shareGroupId;
  const me: MemberTrip = { id: trip.id, userId };
  const local = await prisma.$transaction((tx) => resyncLocal(tx, userId, me, groupId), {
    timeout: SHARE_TX_TIMEOUT_MS,
  });
  const result: ResyncResult = { tripId, ...local, remote: [] };
  const group = await prisma.tripShareGroup.findUnique({
    where: { id: groupId },
    select: { federatedRef: true },
  });
  if (!group?.federatedRef) return result;
  const remotes = await receivingRemotes(prisma, groupId, userId, { queueable: true });
  if (remotes.length === 0) return result;
  await requireTripFederation(userId);
  for (const member of remotes)
    result.remote.push(await resyncRemote(userId, trip.id, groupId, group.federatedRef, member));
  logger.info(
    {
      operation: "trip_share_resync",
      tripId,
      copied: result.copied,
      proposed: result.proposed,
      remote: result.remote.map((r) => ({
        status: r.status,
        sent: r.sent,
        requested: r.requested,
      })),
    },
    "A linked trip was resynced"
  );
  return result;
}

/** Resync every one of the caller's own trips that is in a share group, one after the other. */
export async function resyncAllLinkedTrips(userId: string): Promise<ResyncResult[]> {
  const trips = await prisma.trip.findMany({
    where: { userId, shareGroupId: { not: null } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  const out: ResyncResult[] = [];
  for (const trip of trips) out.push(await resyncLinkedTrip(userId, trip.id));
  return out;
}
