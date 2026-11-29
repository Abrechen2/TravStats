import type { Prisma, TripStop } from "../../../prisma";
import { pickFacts } from "./pick";

/**
 * A timeline stop's facts: what and where it is, and when, as stored with
 * its zone (ADR 0002). Private: notes. Not copied at all: the roadtrip
 * membership (`routeId`, `routeOrderIdx`, `overnight`, `viaPoint`) — a
 * roadtrip's stations are facts of the roadtrip (`facts/roadtrip.ts`) — and `placeId`, which names a place of the
 * sharer's own. `sourceId`/`lodgingStayId` point at the sharer's rows and are
 * re-pointed by the caller at the recipient's copies.
 */
export const STOP_FACT_FIELDS = [
  "orderIdx",
  "domain",
  "title",
  "description",
  "startDate",
  "endDate",
  "lat",
  "lon",
  "startUtc",
  "endUtc",
  "stopZone",
  "precision",
  // The entry's note is a shared fact since 2026-11-29 (owner): whoever travelled together sees it.
  "notes",
] as const satisfies readonly (keyof TripStop)[];

export type StopFactField = (typeof STOP_FACT_FIELDS)[number];

export function stopFacts(row: Pick<TripStop, StopFactField>) {
  return pickFacts(row, STOP_FACT_FIELDS) satisfies Partial<Prisma.TripStopUncheckedCreateInput>;
}
