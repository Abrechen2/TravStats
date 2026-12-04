import type { DbTransaction } from "../../../db";
import { businessMode } from "./gate";

type Where = Record<string, unknown>;

/** A visit that is not business: purpose null counts as not business (never read as private). */
const NOT_BUSINESS: Where = { OR: [{ purpose: null }, { purpose: { not: "business" } }] };

/** A document link whose entry is no unkeyed business visit. */
const NOT_ON_HELD_VISIT: Where = {
  OR: [
    { placeVisitId: null },
    { placeVisit: { shareKey: { not: null } } },
    { placeVisit: NOT_BUSINESS },
  ],
};

/**
 * The extra filter for keying a trip's rows in bulk (first share, link, resync — `keyOps`): a
 * business visit is keyed only under `share` (business/gate.ts), and a document on an unkeyed
 * business visit waits with it. Under `ask` the visits left out are held for the author.
 */
export async function businessKeyFilter(
  c: DbTransaction,
  entity: string,
  ownerId: string,
  tripId: string
): Promise<Where> {
  if (entity === "document") return NOT_ON_HELD_VISIT;
  if (entity !== "placeVisit") return {};
  const mode = await businessMode(c, tripId);
  if (mode === "share") return {};
  if (mode === "ask") await holdBusinessOnTrip(c, ownerId, tripId);
  return NOT_BUSINESS;
}

/** Hold every unkeyed business visit of the owner's trip that is not held or private yet. */
async function holdBusinessOnTrip(c: DbTransaction, ownerId: string, tripId: string) {
  const trip = await c.trip.findUnique({ where: { id: tripId }, select: { shareGroupId: true } });
  if (!trip?.shareGroupId) return;
  const visits = await c.placeVisit.findMany({
    where: { userId: ownerId, tripId, purpose: "business", shareKey: null, businessHold: null },
    select: { id: true },
  });
  if (visits.length === 0) return;
  await c.shareBusinessHold.createMany({
    data: visits.map((v) => ({
      userId: ownerId,
      groupId: trip.shareGroupId as string,
      tripId,
      placeVisitId: v.id,
    })),
    skipDuplicates: true,
  });
}
