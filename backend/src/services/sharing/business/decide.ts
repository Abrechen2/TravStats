import { randomUUID } from "crypto";

import { prisma, type DbTransaction } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import { ADAPTERS } from "../adapters";
import type { Prisma } from "../../../prisma";
import { revivedRecord, toJsonFact, type FactRecord } from "../factValues";
import type { Spread } from "../federation/outbound";
import { SHARE_TX_TIMEOUT_MS, propagateWrites, spreadCreate, spreadUpdate } from "../propagate";
import { BUSINESS_MODES, DEFAULT_BUSINESS_MODE, type BusinessMode } from "./gate";

/**
 * The author's answers to held business visits (business/gate.ts): "Freigeben" shares exactly the
 * chosen visits (and the documents on them), "Privat lassen" keeps them here for good. Only the
 * author's own holds are found; another account's id answers like one that does not exist.
 */

const byAuthor = (userId: string, groupId: string): Spread => ({
  groupId,
  author: { kind: "user", id: userId },
  via: [userId],
  fromOrigin: null,
});

type Hold = NonNullable<Awaited<ReturnType<DbTransaction["shareBusinessHold"]["findFirst"]>>>;

async function release(tx: DbTransaction, userId: string, hold: Hold): Promise<boolean> {
  const adapter = ADAPTERS.placeVisit;
  // Gone first: a visit with a hold loads as `withheld`, which nothing sends.
  await tx.shareBusinessHold.delete({ where: { id: hold.id } });
  const [row] = await adapter.load(tx, [hold.placeVisitId]);
  if (!row || row.userId !== userId || !row.tripId) return false;
  // Shared into the group the visit's trip is in NOW (it may have moved since it was held).
  const trip = await tx.trip.findFirst({
    where: { id: row.tripId, userId },
    select: { shareGroupId: true },
  });
  if (!trip?.shareGroupId) return false;
  const spread = byAuthor(userId, trip.shareGroupId);
  if (row.shareKey) {
    if (hold.kind === "update" && hold.before)
      await spreadUpdate(tx, adapter, spread, row, revivedRecord(hold.before));
  } else {
    const shareKey = randomUUID();
    await adapter.setKey(tx, row.id, shareKey);
    await spreadCreate(tx, adapter, spread, { ...row, shareKey });
  }
  // Its documents waited with it (adapters/document.ts); now keyed, they follow.
  const links = await tx.documentLink.findMany({
    where: { placeVisitId: row.id, shareKey: null },
    select: { id: true },
  });
  await propagateWrites(
    tx,
    userId,
    "document",
    links.map((l) => l.id)
  );
  // A stop or document the group already holds was not kept in step while the visit waited:
  // what changed meanwhile is sent now.
  await flushKeyed(tx, spread, row.id, row.tripId);
  // So did a timeline stop wrapping it.
  const stops = await tx.tripStop.findMany({
    where: { sourceId: row.id, tripId: row.tripId, shareKey: null },
    select: { id: true },
  });
  await propagateWrites(
    tx,
    userId,
    "stop",
    stops.map((s) => s.id)
  );
  return true;
}

/** The facts the group's copy holds (a member here), or none when only other servers hold one. */
async function groupFacts(
  tx: DbTransaction,
  entity: "stop" | "document",
  key: string,
  spread: Spread
): Promise<FactRecord> {
  const copies = await ADAPTERS[entity].copiesOf(tx, key, spread.groupId);
  const author = spread.author.kind === "user" ? spread.author.id : null;
  return copies.find((c) => c.userId !== author)?.facts ?? {};
}

async function flushKeyed(tx: DbTransaction, spread: Spread, visitId: string, tripId: string) {
  const stops = await tx.tripStop.findMany({
    where: { sourceId: visitId, tripId, shareKey: { not: null } },
    select: { id: true },
  });
  const links = await tx.documentLink.findMany({
    where: { placeVisitId: visitId, shareKey: { not: null } },
    select: { id: true },
  });
  for (const [entity, ids] of [
    ["stop", stops.map((s) => s.id)],
    ["document", links.map((l) => l.id)],
  ] as const) {
    for (const row of await ADAPTERS[entity].load(tx, ids)) {
      if (row.withheld || !row.shareKey) continue;
      const before = await groupFacts(tx, entity, row.shareKey, spread);
      await spreadUpdate(tx, ADAPTERS[entity], spread, row, before);
    }
  }
}

async function ownHolds(tx: DbTransaction, userId: string, ids: readonly string[]) {
  return tx.shareBusinessHold.findMany({ where: { userId, id: { in: [...ids] } } });
}

/** "Freigeben": the chosen holds are shared now; returns how many reached the group. */
export async function releaseBusinessHolds(
  userId: string,
  ids: readonly string[]
): Promise<{ released: number }> {
  return prisma.$transaction(
    async (tx) => {
      let released = 0;
      for (const hold of await ownHolds(tx, userId, ids))
        if (await release(tx, userId, hold)) released++;
      return { released };
    },
    { timeout: SHARE_TX_TIMEOUT_MS }
  );
}

/** "Privat lassen": remembered, never asked again for these visits. */
export async function keepBusinessPrivate(
  userId: string,
  ids: readonly string[]
): Promise<{ kept: number }> {
  const { count } = await prisma.shareBusinessHold.updateMany({
    where: { userId, id: { in: [...ids] } },
    data: { state: "private" },
  });
  return { kept: count };
}

/**
 * `never`: every business visit of the trip the group already holds is kept private from now on,
 * so neither its changes nor a document filed on it later reach the group.
 */
async function keepSharedPrivate(tx: DbTransaction, userId: string, tripId: string) {
  const trip = await tx.trip.findUnique({ where: { id: tripId }, select: { shareGroupId: true } });
  if (!trip?.shareGroupId) return;
  const visits = await ADAPTERS.placeVisit.load(
    tx,
    (
      await tx.placeVisit.findMany({
        where: { userId, tripId, purpose: "business", shareKey: { not: null } },
        select: { id: true },
      })
    ).map((v) => v.id)
  );
  for (const v of visits)
    await tx.shareBusinessHold.upsert({
      where: { placeVisitId: v.id },
      create: {
        userId,
        groupId: trip.shareGroupId,
        tripId,
        placeVisitId: v.id,
        kind: "update",
        state: "private",
        before: toJsonFact(v.facts) as Prisma.InputJsonValue,
      },
      update: { state: "private" },
    });
}

const tripNotFound = () => new AppError("Trip not found", 404, "TRIP_NOT_FOUND", "tripId");

export async function tripBusinessMode(
  userId: string,
  tripId: string
): Promise<{ mode: BusinessMode; explicit: boolean }> {
  const trip = await prisma.trip.findFirst({
    where: { id: tripId, userId },
    select: { shareBusinessVisits: true },
  });
  if (!trip) throw tripNotFound();
  const stored = trip.shareBusinessVisits;
  return (BUSINESS_MODES as readonly (string | null)[]).includes(stored)
    ? { mode: stored as BusinessMode, explicit: true }
    : { mode: DEFAULT_BUSINESS_MODE, explicit: false };
}

/**
 * The choice for one share group (the caller's trip of it). `share` releases what is waiting,
 * `never` drops the waiting questions; visits kept private stay private either way.
 */
export async function setTripBusinessMode(
  userId: string,
  tripId: string,
  mode: BusinessMode
): Promise<{ mode: BusinessMode; explicit: true; released: number }> {
  return prisma.$transaction(
    async (tx) => {
      const { count } = await tx.trip.updateMany({
        where: { id: tripId, userId },
        data: { shareBusinessVisits: mode },
      });
      if (count === 0) throw tripNotFound();
      const pending = await tx.shareBusinessHold.findMany({
        where: { userId, tripId, state: "pending" },
      });
      let released = 0;
      if (mode === "share") {
        for (const hold of pending) if (await release(tx, userId, hold)) released++;
      } else if (mode === "never") {
        // A held update keeps its `before` (turned private below), so a later release still
        // sends what the group never got; only unshared visits' questions go.
        const unshared = pending.filter((h) => h.kind === "create").map((h) => h.id);
        await tx.shareBusinessHold.deleteMany({ where: { id: { in: unshared } } });
        await keepSharedPrivate(tx, userId, tripId);
      }
      return { mode, explicit: true as const, released };
    },
    { timeout: SHARE_TX_TIMEOUT_MS }
  );
}
