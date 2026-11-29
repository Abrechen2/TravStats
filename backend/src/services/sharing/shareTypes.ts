import type { DomainKey } from "../../shared/domains";

/**
 * The shareable entry types (design 2026-10-09; rework 2026-10-16, D1) — the
 * ONE list every per-type piece of sharing derives from: the notice
 * vocabulary, the share loop, key operations, detach, bulk sync, the merge,
 * the `.travstats` kinds, the coverage guard and the inbox labels.
 *
 * Order is copy order. Stops come last: a stop resolves the entry it wraps by
 * share key in the recipient's account, so that entry must exist first. A
 * roadtrip sits just before them for the same reason: its stations name a stay
 * and its legs a ferry crossing, both resolved by share key. A tour sits in the
 * same table as a roadtrip and is told apart by `kind` (`routeKind` below). A document comes after
 * everything: its link names the entry it is filed with by share key (2026-11-29).
 *
 * `shareTypes.test.ts` holds this list against the database (every table with
 * a `share_key` column), against `DOMAIN_KEYS` and against the inbox labels.
 */
export const SHARE_ENTITIES = [
  "flight",
  "lodgingStay",
  "cruise",
  "rail",
  "bus",
  "ferry",
  "rental",
  "placeVisit",
  "roadtrip",
  "tour",
  "stop",
  "document",
] as const;
export type ShareEntity = (typeof SHARE_ENTITIES)[number];

/** The Prisma delegate behind a type — what `keyOps.delegateOf` switches over. */
export type ShareDelegate =
  | "flight"
  | "lodgingStay"
  | "cruise"
  | "railJourney"
  | "busJourney"
  | "ferryJourney"
  | "rentalBooking"
  | "placeVisit"
  | "tripRoute"
  | "tripStop"
  | "documentLink";

/** The entry kinds of a `.travstats` file (`trip/exchange/format.ts`). */
export type ExchangeKind =
  "flight" | "stay" | "cruise" | "rail" | "bus" | "ferry" | "rental" | "roadtrip" | "stop";

export interface ShareTypeMeta {
  /** The domain whose entries these are; null for a timeline stop and a document (no domain). */
  readonly domain: DomainKey | null;
  readonly delegate: ShareDelegate;
  /** The SQL table (`@@map`), as `information_schema` names it. */
  readonly table: string;
  /** The key in a share's `created` counts — the wire name since S1. */
  readonly countKey: string;
  /** The `.travstats` kind; null while the file format does not carry the type. */
  readonly exchangeKind: ExchangeKind | null;
}

/**
 * A roadtrip and a tour are two types over ONE table (`trip_routes`), told apart by its `kind`
 * column. Every query that reads "the rows of this type" filters on it; a type of its own table has
 * no such filter. Absent here: the type's rows are the whole table (or, for a stop, a trip's).
 */
export const ROUTE_KINDS = { roadtrip: "roadtrip", tour: "tour" } as const;
export type RouteEntity = keyof typeof ROUTE_KINDS;
export const isRouteEntity = (e: ShareEntity): e is RouteEntity => Object.hasOwn(ROUTE_KINDS, e);

export const SHARE_TYPES = {
  flight: {
    domain: "flight",
    delegate: "flight",
    table: "flights",
    countKey: "flights",
    exchangeKind: "flight",
  },
  lodgingStay: {
    domain: "lodging",
    delegate: "lodgingStay",
    table: "lodging_stays",
    countKey: "lodgingStays",
    exchangeKind: "stay",
  },
  cruise: {
    domain: "cruise",
    delegate: "cruise",
    table: "cruises",
    countKey: "cruises",
    exchangeKind: "cruise",
  },
  rail: {
    domain: "rail",
    delegate: "railJourney",
    table: "rail_journeys",
    countKey: "railJourneys",
    exchangeKind: "rail",
  },
  bus: {
    domain: "bus",
    delegate: "busJourney",
    table: "bus_journeys",
    countKey: "busJourneys",
    exchangeKind: "bus",
  },
  ferry: {
    domain: "ferry",
    delegate: "ferryJourney",
    table: "ferry_journeys",
    countKey: "ferryJourneys",
    exchangeKind: "ferry",
  },
  rental: {
    domain: "rental",
    delegate: "rentalBooking",
    table: "rental_bookings",
    countKey: "rentals",
    exchangeKind: "rental",
  },
  placeVisit: {
    domain: "poi",
    delegate: "placeVisit",
    table: "place_visits",
    countKey: "placeVisits",
    // The .travstats file carries no place visits.
    exchangeKind: null,
  },
  roadtrip: {
    domain: "roadtrip",
    delegate: "tripRoute",
    table: "trip_routes",
    countKey: "roadtrips",
    exchangeKind: "roadtrip",
  },
  tour: {
    domain: "tour",
    delegate: "tripRoute",
    table: "trip_routes",
    countKey: "tours",
    // The .travstats file carries roadtrips only; a tour on a trip is not in it (T1b scope).
    exchangeKind: null,
  },
  stop: {
    domain: null,
    delegate: "tripStop",
    table: "trip_stops",
    countKey: "stops",
    exchangeKind: "stop",
  },
  // A document's shareable row is its LINK to a shared entry or trip (2026-11-29); the bytes
  // travel on their own (`documents/transfer.ts`), after the receiver confirms.
  document: {
    domain: null,
    delegate: "documentLink",
    table: "document_links",
    countKey: "documents",
    exchangeKind: null,
  },
} as const satisfies Readonly<Record<ShareEntity, ShareTypeMeta>>;

type CountKey = (typeof SHARE_TYPES)[ShareEntity]["countKey"];
/** What one share created in the recipient's account, per type. */
export type CopyCounts = Record<CountKey, number>;

export function emptyCounts(): CopyCounts {
  return Object.fromEntries(SHARE_ENTITIES.map((e) => [SHARE_TYPES[e].countKey, 0])) as CopyCounts;
}

/**
 * Every domain, shared or not, with the reason. `Record<DomainKey, …>` makes a
 * domain added to `shared/domains.ts` a compile error here until someone
 * decides — the step forgotten for bus and ferry.
 */
export const DOMAIN_SHARING: Readonly<Record<DomainKey, ShareEntity | { notShared: string }>> = {
  flight: "flight",
  cruise: "cruise",
  lodging: "lodgingStay",
  // Owner, 2026-11-29: whoever shares the trip was there too. Reverses decision 2 of 2026-10-09;
  // each account can still switch places off per sharing person (`typePrefs.ts`).
  poi: "placeVisit",
  roadtrip: "roadtrip",
  rail: "rail",
  rental: "rental",
  bus: "bus",
  ferry: "ferry",
  tour: "tour",
};

/** What a copy is marked with where the table has a `dataSource` column. */
export const SHARED_SOURCE = "shared";
