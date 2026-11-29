import type { BusJourney, Prisma } from "../../../prisma";
import { jsonForWrite, pickFacts } from "./pick";

/**
 * A bus ride's facts (forgejo#288 sweep; rail's rule): operator, line and kind
 * of service, both terminals with address, position, country and zone, the
 * times as stored (real instants, ADR 0002), the frozen road line, what
 * actually happened, status and delay. Private: fare class, seat, booking
 * reference, price and FX snapshot, notes, tags, companions.
 */
export const BUS_FACT_FIELDS = [
  "operator",
  "lineName",
  "rideKind",
  "depStationName",
  "depAddress",
  "depLat",
  "depLon",
  "depCountry",
  "depTimezone",
  "arrStationName",
  "arrAddress",
  "arrLat",
  "arrLon",
  "arrCountry",
  "arrTimezone",
  "departureTime",
  "arrivalTime",
  "depPrecision",
  "arrPrecision",
  "distanceKm",
  "distanceSource",
  // The hand-drawn line (GitHub #409, `services/bus/busManualRoute.ts`) lives in exactly these
  // two columns, `geometrySource = manual` with the points or with null for "keep straight", so
  // it travels like the ferry's line; no pair table, no extra wire field
  // (`__tests__/busManualRoute.share.test.ts`).
  "geometry",
  "geometrySource",
  "actualDepartureTime",
  "actualArrivalTime",
  "status",
  "delayMinutes",
  // The entry's note is a shared fact since 2026-11-29 (owner): whoever travelled together sees it.
  "notes",
] as const satisfies readonly (keyof BusJourney)[];

export type BusFactField = (typeof BUS_FACT_FIELDS)[number];

export function busFacts(row: Pick<BusJourney, BusFactField>) {
  const facts = pickFacts(row, BUS_FACT_FIELDS);
  return {
    ...facts,
    geometry: jsonForWrite(facts.geometry),
  } satisfies Partial<Prisma.BusJourneyUncheckedCreateInput>;
}
