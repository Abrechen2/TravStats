import type { Place, PlaceVisit } from "../../../prisma";
import { parsePurposeKey } from "../../../shared/purposeCatalogue";
import { pickFacts } from "./pick";

/**
 * A place visit's facts (owner, 2026-11-29: whoever shares the trip was there too). Shared: when,
 * the note and the purpose — a built-in purpose only, since a custom one names a catalogue row of
 * the sharer's own. The place travels as the pseudo-fact `place` (`PLACE_FACT_FIELDS`) and is
 * matched in each account against its own places (`adapters/placeVisit.ts`). Private and absent:
 * the companions, the rating, the photos, how the row was written, the remembered-facts note and
 * the order inside a day.
 */
export const PLACE_VISIT_FACT_FIELDS = [
  "visitedAt",
  "visitedAtUtc",
  "visitedZone",
  "visitedPrecision",
  "purpose",
  "purposeKey",
  "notes",
] as const satisfies readonly (keyof PlaceVisit)[];

export type PlaceVisitFactField = (typeof PLACE_VISIT_FACT_FIELDS)[number];

/** What identifies a place across accounts: name, position and category, plus what describes it. */
export const PLACE_FACT_FIELDS = [
  "name",
  "localName",
  "category",
  "lat",
  "lon",
  "address",
  "city",
  "country",
  "isoCountryCode",
  "externalRef",
] as const satisfies readonly (keyof Place)[];

export type PlaceFactField = (typeof PLACE_FACT_FIELDS)[number];
export type PlaceFacts = Pick<Place, PlaceFactField>;

/** A custom purpose names the sharer's own catalogue row: it travels as its kind alone. */
export function sharedPurposeKey(value: string | null): string | null {
  return parsePurposeKey(value)?.type === "custom" ? null : value;
}

export function placeVisitFacts(row: Pick<PlaceVisit, PlaceVisitFactField>) {
  const facts = pickFacts(row, PLACE_VISIT_FACT_FIELDS);
  return { ...facts, purposeKey: sharedPurposeKey(facts.purposeKey) };
}

export const placeFacts = (row: PlaceFacts): PlaceFacts => pickFacts(row, PLACE_FACT_FIELDS);
