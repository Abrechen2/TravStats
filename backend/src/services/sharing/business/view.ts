import { prisma } from "../../../db";
import type { VisitTimes } from "../../../schemas/times";
import { visitTimes } from "../../places/timesDto";
import { BUSINESS_MODES, DEFAULT_BUSINESS_MODE, type BusinessMode } from "./gate";

/**
 * The author's inbox view of held business visits: ONE entry per trip that grows as visits are
 * held ("3 geschäftliche Besuche warten auf deine Freigabe"), with the visits to answer one by
 * one. The heading carries counts only; the visits are the author's own rows. Trips with a set
 * choice and nothing waiting follow with `count: 0`.
 */
export interface BusinessHoldEntry {
  id: string;
  placeVisitId: string;
  kind: "create" | "update";
  placeName: string;
  times: VisitTimes;
}

export interface BusinessHoldTrip {
  tripId: string;
  tripName: string;
  mode: BusinessMode;
  count: number;
  updatedAt: string;
  entries: BusinessHoldEntry[];
}

const asMode = (v: string | null): BusinessMode =>
  (BUSINESS_MODES as readonly (string | null)[]).includes(v)
    ? (v as BusinessMode)
    : DEFAULT_BUSINESS_MODE;

export async function listBusinessHolds(userId: string): Promise<BusinessHoldTrip[]> {
  const holds = await prisma.shareBusinessHold.findMany({
    where: { userId, state: "pending" },
    orderBy: { createdAt: "asc" },
    include: {
      trip: { select: { id: true, name: true, shareBusinessVisits: true } },
      placeVisit: {
        select: {
          visitedAt: true,
          visitedAtUtc: true,
          visitedZone: true,
          visitedPrecision: true,
          place: { select: { name: true } },
        },
      },
    },
  });
  const byTrip = new Map<string, BusinessHoldTrip>();
  for (const h of holds) {
    const trip =
      byTrip.get(h.tripId) ??
      ({
        tripId: h.tripId,
        tripName: h.trip.name,
        mode: asMode(h.trip.shareBusinessVisits),
        count: 0,
        updatedAt: h.updatedAt.toISOString(),
        entries: [],
      } satisfies BusinessHoldTrip);
    trip.entries.push({
      id: h.id,
      placeVisitId: h.placeVisitId,
      kind: h.kind === "update" ? "update" : "create",
      placeName: h.placeVisit.place.name,
      times: visitTimes(h.placeVisit),
    });
    trip.count = trip.entries.length;
    if (h.updatedAt.toISOString() > trip.updatedAt) trip.updatedAt = h.updatedAt.toISOString();
    byTrip.set(h.tripId, trip);
  }
  // A trip whose choice was set keeps its line with nothing waiting, so the choice stays changeable.
  const chosen = await prisma.trip.findMany({
    where: {
      userId,
      shareGroupId: { not: null },
      shareBusinessVisits: { not: null },
      id: { notIn: [...byTrip.keys()] },
    },
    select: { id: true, name: true, shareBusinessVisits: true, updatedAt: true },
  });
  const settled = chosen.map((t): BusinessHoldTrip => ({
    tripId: t.id,
    tripName: t.name,
    mode: asMode(t.shareBusinessVisits),
    count: 0,
    updatedAt: t.updatedAt.toISOString(),
    entries: [],
  }));
  const waiting = [...byTrip.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return [...waiting, ...settled];
}

/** Trips with held business visits: each is one inbox entry. */
export async function businessHoldTripCount(userId: string): Promise<number> {
  const rows = await prisma.shareBusinessHold.groupBy({
    by: ["tripId"],
    where: { userId, state: "pending" },
  });
  return rows.length;
}
