import type { PlaceLabelMode } from "../lib/placeLabel";

import type { Place } from "./place";

// Frontend view of place lists and the shipped checklists. Mirrors
// backend/prisma/schema.prisma (`PlaceList`, `PlaceListEntry`, `CuratedList`,
// `CuratedPlace`, `PlaceVisitPhoto`) and the routes under
// backend/src/routes/placeLists*. Hand-mirrored literal types, the same
// convention types/place.ts and types/lodging.ts already follow.
//
// Dates cross the wire as ISO strings, never `Date` objects.

/**
 * The place as it appears INSIDE a list entry.
 *
 * The list endpoint strips `visits` and the derived visit aggregates: it loads
 * them only to apply the counting rule and then drops them, because a list page
 * showing thirty places has no use for every visit row of each. Modelled as an
 * Omit rather than a fresh interface so a new `Place` field cannot silently go
 * missing here.
 */
export type PlaceListPlace = Omit<
  Place,
  "visits" | "visitCount" | "plannedVisitCount" | "lastVisitAt"
>;

export interface PlaceListEntry {
  id: string;
  listId: string;
  placeId: string;
  sortIdx: number;
  createdAt: string;
  /** `brandRule` / `import` when automation added the entry; absent on older servers. */
  createdBy?: string | null;
  /** A plugin-fed list's row fields; the server sends them back as stored. */
  externalFields?: Record<string, unknown> | null;
  place: PlaceListPlace;
}

export interface PlaceList {
  id: string;
  name: string;
  description: string | null;
  /** Hex. What `list` colour mode resolves a pin through. */
  color: string;
  icon: string | null;
  /**
   * What this list's places are labelled with on the map — the list's DEFAULT
   * only. The map's own control overrides it for the whole map, and a list with
   * no `icon` shows names whatever this says. Resolve it through
   * `lib/placeLabel.ts`, never by reading this field directly.
   */
  labelMode: PlaceLabelMode;
  sortIdx: number;
  /**
   * Non-null when this list is a SUBSCRIPTION to a shipped checklist. Then the
   * name and the membership come from the catalog and the server refuses to
   * change either — colour, icon and label mode stay the user's.
   */
  curatedKey: string | null;
  createdAt: string;
  updatedAt: string;

  // ---- server-derived, never stored ----
  /** Rows in the list, wishlist entries included. */
  placeCount: number;
  /** Of those, the ones that actually happened — the future-date rule applies. */
  visitedCount: number;
  countryCount: number;
  /** Present only on the single-list responses and after a mutation. */
  entries?: PlaceListEntry[];
}

export interface PlaceListInput {
  name: string;
  description?: string | null;
  color?: string;
  icon?: string | null;
  labelMode?: PlaceLabelMode;
  sortIdx?: number;
}

/** One shipped checklist as the catalog lists it. */
export interface CuratedListSummary {
  key: string;
  /** German primary. */
  name: string;
  /** English mirror, or null where the name is the same in both languages. */
  nameEn: string | null;
  description: string | null;
  descriptionEn: string | null;
  icon: string | null;
  itemCount: number;
  tickedCount: number;
  subscribed: boolean;
  /** The user's `PlaceList` id for this checklist, or null when not subscribed. */
  listId: string | null;
  color: string | null;
}

/**
 * One row on the progress screen — the one screen in the app that renders two
 * kinds of row. `ticked: false` is a GHOST: a catalog target, not yet a place.
 */
export interface CuratedProgressItem {
  itemId: string;
  name: string;
  nameEn: string | null;
  lat: number;
  lon: number;
  country: string | null;
  isoCountryCode: string | null;
  /** Server-resolved. Istanbul's historic areas come back as Europe and
   *  Cappadocia as Asia, which a country code alone could not tell apart. */
  continent: string | null;
  blurb: string | null;
  blurbEn: string | null;
  ticked: boolean;
  /** The real `Place` behind a ticked row; null for a ghost. */
  placeId: string | null;
  lastVisitAt: string | null;
}

export interface CuratedProgress {
  key: string;
  name: string;
  nameEn: string | null;
  description: string | null;
  descriptionEn: string | null;
  icon: string | null;
  subscribed: boolean;
  listId: string | null;
  color: string | null;
  itemCount: number;
  tickedCount: number;
  items: CuratedProgressItem[];
}

/** How strong the evidence is that the user already stood there. */
export type SuggestionConfidence = "high" | "medium" | "low";

/**
 * What kind of recorded travel produced a suggestion.
 *
 * Mirrors `SuggestionAnchorKind` in backend/src/services/places/visitSuggestions.ts.
 * It is a runtime array, not a bare union, because the union alone drifted
 * silently: the backend gained a fifth kind (`photo`) and this copy kept four,
 * so nothing was red while every photo suggestion rendered the raw i18n key
 * `places:checklist.anchor.photo` on screen. A list a test can iterate is a
 * list a test can hold against the translations — see
 * src/i18n/__tests__/suggestionAnchorCopy.test.ts.
 */
export const SUGGESTION_ANCHOR_KINDS = [
  "place",
  "lodging",
  "cruise_port",
  "flight",
  "photo",
] as const;

export type SuggestionAnchorKind = (typeof SUGGESTION_ANCHOR_KINDS)[number];

/**
 * "You were probably here", with its reason attached.
 *
 * A suggestion is never a tick. It carries the anchor that produced it so the
 * user can judge it — "Hotel Roma, 3 km" is checkable, "wahrscheinlich" alone
 * is not.
 */
export interface VisitSuggestion {
  itemId: string;
  confidence: SuggestionConfidence;
  distanceKm: number;
  anchorKind: SuggestionAnchorKind;
  anchorLabel: string;
  /** What a tick would record as the visit date. Null when the anchor had none. */
  visitedAt: string | null;
}

export interface CuratedSuggestions {
  key: string;
  /** How much recorded travel there was to match against. Zero means "add some
   *  travel first", which is a different empty state from "nothing matched". */
  anchorCount: number;
  openCount: number;
  suggestions: VisitSuggestion[];
}

export interface PlaceVisitPhoto {
  id: string;
  /** Server-built path — always use this, never rebuild it from the id. */
  url: string;
  caption: string | null;
  sortIdx: number;
  mimetype: string;
  sizeBytes: number;
  immichAssetId: string | null;
  /** Photo source of `immichAssetId`; absent from servers before PhotoPrism. */
  provider?: "immich" | "photoprism";
  /** `auto`: linked by the server's matcher, not picked by the user. */
  provenance?: "manual" | "auto";
  createdAt: string;
}

/** `GET /place-lists/:id/members`: how a place got into the list. */
export type ListMemberSource = "manual" | "rule" | "import" | "plugin";

export const LIST_SORT_KEYS = [
  "lastVisit",
  "firstVisit",
  "name",
  "country",
  "visitCount",
  "addedAt",
  "distance",
  "custom",
] as const;
export type ListSortKey = (typeof LIST_SORT_KEYS)[number];

export interface ListMemberRow {
  entryId: string;
  placeId: string;
  name: string;
  category: string;
  country: string | null;
  countryCode: string | null;
  city: string | null;
  visitCount: number;
  /** Local day, `YYYY-MM-DD`. */
  firstVisit: string | null;
  lastVisit: string | null;
  addedAt: string;
  sortIdx: number;
  source: ListMemberSource;
  distanceKm: number | null;
  external: { id: string; label?: string; fields: Record<string, string> } | null;
  visits: { id: string; date: string | null }[];
}

export interface ListMembersPage {
  purposeCount?: number;
  hasExternalReference?: boolean;
  rows: ListMemberRow[];
  total: number;
  page: number;
  pageSize: number;
  columns: { key: string; label: { de: string; en: string } }[];
  hasHome: boolean;
}
