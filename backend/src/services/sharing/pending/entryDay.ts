import type { ShareEntity } from "../shareTypes";

const ISO_DAY = /^(\d{4}-\d{2}-\d{2})(?:$|T)/;

/**
 * The fact that says when an entry starts, per share type. `null` is a decision
 * too: a document (its `issuedOn` is when the ticket was bought, not when the
 * trip is), a roadtrip (its dates live on its stations) carry no day of their
 * own. A `Record` over `ShareEntity`, so a new share type fails the type check
 * until someone chooses (forgejo#469).
 */
export const ENTRY_START_FACT: Record<ShareEntity, string | null> = {
  flight: "departureTime",
  rail: "departureTime",
  bus: "departureTime",
  ferry: "departureTime",
  rental: "pickupTime",
  cruise: "startDate",
  lodgingStay: "checkIn",
  placeVisit: "visitedAt",
  tour: "tourDate",
  stop: "startDate",
  roadtrip: null,
  document: null,
};

/**
 * The day a pending create lands on, from its type's start fact; null when the
 * type names none or the fact is no date. The inbox compares it with the
 * receiving trip's days and warns past `TRIP_LINK_REACH_DAYS`; a day or two of
 * zone drift does not matter at that scale, so the UTC day is enough.
 */
export function entryDayOf(
  entity: ShareEntity,
  facts: Readonly<Record<string, unknown>>
): string | null {
  const key = ENTRY_START_FACT[entity];
  const value = key === null ? undefined : facts[key];
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  return typeof value === "string" ? (ISO_DAY.exec(value)?.[1] ?? null) : null;
}
