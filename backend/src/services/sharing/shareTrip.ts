import { prisma } from "../../db";
import { holdMissingDocuments } from "./documents/holdLocal";
import { typeAllowed } from "./typePrefs";
import type { DbTransaction } from "../../db";
import { linkAdditionsOf, undoAdditions } from "./linkAdditions";
import { AppError } from "../../middleware/errorHandler";
import type { Prisma } from "../../prisma";
import { consentRequired } from "./consent";
import { mayOfferTripTo } from "../friends/authz";
import { copyMissing, joinedMeta, type CopiedEntry } from "./copyInto";
import { groupBookingTotals, type MemberBookingTotal } from "./bookingTotals";
import { detachTrip } from "./detach";
import { assignShareKeys } from "./keyOps";
import {
  SHARE_ENTITIES,
  SHARE_TYPES,
  emptyCounts,
  type CopyCounts,
  type ShareEntity,
} from "./shareTypes";
import { missingGroupConsent, type MemberTrip } from "./members";
import { noticeMeta, recordEntryNotice } from "./propagate";
import { tripFacts } from "./facts";
import { restatusTrips } from "../trip/restatusTrips";
import { tripPeople, type TripPerson } from "./tripPeople";
import { requireHome } from "./federation/offerBuild";
import { queueRoster } from "./federation/roster";
import { placeLocalSharerCompanion } from "./remoteCompanion";
import { notifyTripShared } from "../notifications/dispatcher";
import { PERSON_SELECT, toPerson, type SharePerson } from "./people";

/**
 * Sharing one trip with a linked, consenting companion (design 2026-10-09,
 * decision 5) and leaving a share group again.
 *
 * Decision 1 is the shape of all of it: the recipient gets a COMPLETE trip of
 * their own — trip, flights, stays, cruises, rail and bus rides, rentals, stops —
 * joined to the sharer's by a `TripShareGroup` and, entry by entry, by a
 * common `shareKey`. Nothing is ever shared as one row between two accounts,
 * so every statistic keeps counting exactly the rows its user owns.
 */

/** Long enough for a trip of a few hundred entries; one transaction either way. */
const SHARE_TX_TIMEOUT_MS = 60_000;

const tripNotFound = () => new AppError("Trip not found", 404, "TRIP_NOT_FOUND", "tripId");

export interface ShareResult {
  groupId: string;
  /** False when the recipient already held a copy and only missing entries were added. */
  tripCreated: boolean;
  created: CopyCounts;
}

async function ownTrip(client: Pick<DbTransaction, "trip">, userId: string, tripId: string) {
  const trip = await client.trip.findFirst({ where: { id: tripId, userId } });
  if (!trip) throw tripNotFound();
  return trip;
}

/** The recipient's copy of the group's trip, created from the sharer's facts if missing. */
async function recipientTrip(
  tx: DbTransaction,
  owner: Prisma.TripGetPayload<object>,
  groupId: string,
  recipientId: string
): Promise<{ id: string; created: boolean }> {
  const existing = await tx.trip.findFirst({
    where: { userId: recipientId, shareGroupId: groupId },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  if (existing) return { id: existing.id, created: false };
  const created = await tx.trip.create({
    data: { ...tripFacts(owner), userId: recipientId, shareGroupId: groupId },
    select: { id: true },
  });
  return { id: created.id, created: true };
}

/**
 * Owner decision 2026-10-16: joining a group hands the newcomer writes into
 * every member's copy, so the sharer's consent alone does not admit them. Each
 * other current member must have an accepted consent with the recipient.
 */
async function requireGroupConsent(
  tx: DbTransaction,
  groupId: string,
  sharerId: string,
  recipientId: string
): Promise<void> {
  if ((await missingGroupConsent(tx, groupId, sharerId, recipientId)).length > 0) {
    throw new AppError(
      "Not every member of this trip has agreed to sharing with this account",
      403,
      "SHARE_GROUP_CONSENT_REQUIRED"
    );
  }
}

/**
 * The share's one `shared` notice counts what was created. An own entry that was
 * joined gets a notice of its own — the record "delete yours too" reads to keep
 * it (ownOriginal.ts) — and so does a copy of an entry the recipient also holds
 * on another trip ("possibly a duplicate", with link/keep).
 */
async function noticeMovedIn(
  tx: DbTransaction,
  entity: ShareEntity,
  groupId: string,
  actorId: string,
  recipient: MemberTrip,
  copied: readonly CopiedEntry[]
): Promise<void> {
  for (const entry of copied) {
    if (!entry.joined && !entry.duplicateOf) continue;
    await recordEntryNotice(tx, {
      recipient,
      groupId,
      actorId,
      kind: "created",
      entity,
      shareKey: entry.source.shareKey as string,
      // `via: "share"`: the share moved it, not a later addition of the actor's.
      after: {
        ...noticeMeta(entry.source, recipient, entry.id),
        ...joinedMeta(entry),
        via: "share",
      },
    });
  }
}

export async function shareTrip(
  userId: string,
  tripId: string,
  companionId: string
): Promise<ShareResult> {
  const companion = await prisma.companion.findFirst({ where: { id: companionId, userId } });
  if (!companion) throw new AppError("Companion not found", 404, "COMPANION_NOT_FOUND");
  if (!companion.linkedUserId) {
    throw new AppError(
      "This companion is not linked to an account",
      409,
      "SHARE_COMPANION_NOT_LINKED"
    );
  }
  return shareTripWithUser(userId, tripId, companion.linkedUserId);
}

/**
 * The share itself, for a recipient already known as an account: a linked companion
 * (`shareTrip`) or a co-planner of a TravPlan (forgejo#404, spec §6.4).
 */
export async function shareTripWithUser(
  userId: string,
  tripId: string,
  recipientId: string
): Promise<ShareResult> {
  // The phone is told after the commit, never from inside the transaction.
  type Told = { id: string; tripName: string; from: string };
  let told: Told | null = null;
  const result = await prisma.$transaction(
    async (tx) => {
      const trip = await ownTrip(tx, userId, tripId);
      // Same answer as `requestConsent` gives for a deactivated account.
      const recipient = await tx.user.findFirst({
        where: { id: recipientId, isActive: true },
        select: { id: true },
      });
      if (!recipient)
        throw new AppError("No such user on this server", 404, "SHARE_USER_NOT_FOUND");
      // Asked again on every share, not only when linking: a consent can be
      // withdrawn after the link was made.
      if (!(await mayOfferTripTo(tx, userId, recipientId))) throw consentRequired();

      if (trip.shareGroupId) {
        // A trip that came from another server is shared on from its home (F5, F-S4e): a
        // member added here would receive and send changes nobody there agreed to. Ask the home
        // instead (`add-request`).
        await requireHome(tx, userId, trip.shareGroupId);
        await requireGroupConsent(tx, trip.shareGroupId, userId, recipientId);
      }
      let groupId = trip.shareGroupId;
      if (!groupId) {
        const group = await tx.tripShareGroup.create({ data: { createdById: userId } });
        groupId = group.id;
        await tx.trip.update({ where: { id: trip.id }, data: { shareGroupId: groupId } });
      }
      await assignShareKeys(tx, userId, trip.id);

      const target = await recipientTrip(tx, trip, groupId, recipientId);
      // Registry order: stops last, they resolve the entries they wrap by key.
      const created = emptyCounts();
      for (const entity of SHARE_ENTITIES) {
        // A type switched off between the two ("Orte teilen", 2026-11-29) is not copied.
        if (!(await typeAllowed(tx, entity, { kind: "user", id: userId }, recipientId))) continue;
        if (entity === "document") {
          // Documents wait for the recipient's confirmation; the file becomes theirs then.
          await holdMissingDocuments(tx, userId, trip.id, groupId, {
            userId: recipientId,
            id: target.id,
          });
          continue;
        }
        const copied = await copyMissing(
          tx,
          entity,
          { userId, tripId: trip.id },
          { userId: recipientId, tripId: target.id }
        );
        created[SHARE_TYPES[entity].countKey] = copied.filter((e) => !e.joined).length;
        await noticeMovedIn(
          tx,
          entity,
          groupId,
          userId,
          { userId: recipientId, id: target.id },
          copied
        );
      }
      await restatusTrips([target.id], tx);
      // Someone joined a trip that is also shared across servers: they learn it (F-S4e roster).
      if (target.created) await queueRoster(tx, groupId);

      // One person, one companion (2026-11-24): the new trip names its sharer.
      if (target.created) {
        const sharer = await tx.user.findUniqueOrThrow({
          where: { id: userId },
          select: PERSON_SELECT,
        });
        const from = toPerson(sharer).displayName;
        await placeLocalSharerCompanion(tx, recipientId, target.id, toPerson(sharer));
        told = { id: target.id, tripName: trip.name, from };
      }
      const anything = target.created || Object.values(created).some((n) => n > 0);
      if (anything) {
        await tx.shareNotice.create({
          data: {
            userId: recipientId,
            groupId,
            actorId: userId,
            kind: "shared",
            entityType: "trip",
            entityKey: target.id,
            after: {
              tripName: trip.name,
              tripCreated: target.created,
              created: { ...created },
              // Taken without a question: the recipient's consent said yes beforehand. The inbox
              // says so and links to that setting.
              autoAccepted: true,
            },
          },
        });
      }
      return { groupId, tripCreated: target.created, created };
    },
    { timeout: SHARE_TX_TIMEOUT_MS }
  );
  // Assigned inside the callback, which TypeScript's narrowing does not follow.
  const arrived = told as Told | null;
  if (arrived) void notifyTripShared(recipientId, { state: "accepted", ...arrived });
  return result;
}

/**
 * Leave the group: the caller's copy stays as an ordinary trip (decision 5),
 * its keys and its group are cleared, every other member is told.
 */
export async function leaveGroup(userId: string, tripId: string): Promise<{ left: true }> {
  return prisma.$transaction(async (tx) => {
    const trip = await ownTrip(tx, userId, tripId);
    if (!trip.shareGroupId) {
      throw new AppError("This trip is not shared", 409, "SHARE_TRIP_NOT_SHARED");
    }
    // Undo of a link also takes back the one-sided entries it added (owner, 2026-11-28).
    await undoAdditions(
      tx,
      userId,
      trip.shareGroupId,
      trip.id,
      await linkAdditionsOf(tx, userId, trip)
    );
    await detachTrip(tx, userId, trip);
    return { left: true as const };
  });
}

export interface TripSharingView {
  groupId: string | null;
  /** Companions and group members of the trip, each with their sharing state. */
  people: TripPerson[];
  /** Accounts that accepted the caller's consent request. */
  linkableUsers: SharePerson[];
  /** The other members' booking totals for their trip of the group, read-only (decision 2). */
  bookingTotals: MemberBookingTotal[];
}

/** Who holds this trip besides the caller, and whom the caller could share it with. */
export async function tripSharingView(userId: string, tripId: string): Promise<TripSharingView> {
  const trip = await ownTrip(prisma, userId, tripId);
  const [people, bookingTotals] = await Promise.all([
    tripPeople(userId, trip),
    trip.shareGroupId ? groupBookingTotals(trip.shareGroupId, userId) : Promise.resolve([]),
  ]);
  return { groupId: trip.shareGroupId, ...people, bookingTotals };
}
