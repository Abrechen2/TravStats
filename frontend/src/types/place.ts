import type { LocalTimeInput } from "../shared/time";
import type { PlaceVisitPhoto } from "./placeList";
import type { VisitTimes } from "./times";

// Frontend view of the `poi` domain (Places). Mirrors
// backend/prisma/schema.prisma (`Place`, `PlaceVisit`) and
// backend/src/schemas/place.ts. Hand-mirrored literal types rather than a
// cross-package import — the same convention types/lodging.ts and
// types/cruise.ts already follow.
//
// Dates cross the wire as ISO strings, never `Date` objects.

export interface PlaceVisit {
  id: string;
  /** "Aus der Erinnerung" (docs/superpowers/specs/2026-11-22-remembered-facts.md); absent on older servers. */
  provenance?: "recorded" | "remembered" | null;
  rememberedOn?: string | null;
  rememberedNote?: string | null;
  /** Private or business; null is unknown, absent on older servers. */
  purpose?: "private" | "business" | null;
  /** The detailed purpose beside the kind (`builtin:…` | `custom:…`); null: the kind alone. */
  purposeKey?: string | null;
  placeId: string;
  tripId: string | null;
  /** ISO string, or null for a visit the user cannot date — which still counts. */
  visitedAt: string | null;
  orderIdx: number;
  notes: string | null;
  rating: number | null;
  createdAt: string;
  updatedAt: string;
  /** Who wrote the row without the owner's hand (`brandRule`, `import`, …); absent on older servers. */
  createdBy?: string | null;
  /** web | companion | import | suggestion | api; absent on older servers. */
  writtenVia?: string | null;
  /**
   * Photo proof. Present on the DETAIL response only — the list endpoint omits
   * it deliberately, because a gallery per row is a page of joins nobody asked
   * for. Optional here rather than in a second type so a detail payload and a
   * list payload stay the same shape everywhere else.
   */
  photos?: PlaceVisitPhoto[];
  /** Documents filed against the visit. DETAIL response only, like `photos`. */
  documentCount?: number;
  /** ADR 0002 phase 4 — read through lib/entityTimes.ts. */
  times?: VisitTimes;
}

export interface Place {
  countryVisitKind?: "visit" | "transit";
  id: string;
  /** In Latin script wherever one is known. */
  name: string;
  /**
   * The name in the place's own script, beside `name` — null when there is
   * none (forgejo#199). Optional: a payload from before the column omits it.
   */
  localName?: string | null;
  /** A built-in key or the name of one of the user's own categories. */
  category: string;
  /** Always present — a place that cannot be drawn is not creatable. */
  lat: number;
  lon: number;
  address: string | null;
  city: string | null;
  /** Free text as the source wrote it. Group and count on `isoCountryCode`. */
  country: string | null;
  isoCountryCode: string | null;
  externalRef: string | null;
  curatedItemId: string | null;
  /** Logbook (`true`) or wishlist (`false`). Independent of whether visits exist. */
  visited: boolean;
  /** The lead photograph the user chose; null means "the first one". */
  coverPhotoId?: string | null;
  notes: string | null;
  /** Free-form labels (forgejo#405). Absent on older backends. */
  tags?: string[];
  dataSource: string | null;
  createdAt: string;
  updatedAt: string;

  visits: PlaceVisit[];

  // ---- server-derived, never stored ----
  /** Visits that have actually happened — future-dated ones excluded. */
  visitCount: number;
  /** Visits still in the future. Shown separately, counted nowhere. */
  plannedVisitCount: number;
  /** Most recent completed visit, or null when undated / never visited. */
  lastVisitAt: string | null;
  /**
   * Resolved by the SERVER from the country code, coordinates as the fallback.
   * One of the seven `Continent` values, or null when neither could answer.
   * Not mirrored as a union here: the client only sorts and labels it, and a
   * second copy of that vocabulary is a second thing to keep in step.
   */
  continent: string | null;
}

export interface PlaceInput {
  countryVisitKind?: "visit" | "transit";
  name: string;
  /** Null clears it; left out on create, a name glued from both scripts is split by the server. */
  localName?: string | null;
  /** A built-in key or the name of one of the user's own categories. */
  category: string;
  lat: number;
  lon: number;
  address?: string | null;
  city?: string | null;
  country?: string | null;
  externalRef?: string | null;
  notes?: string | null;
  tags?: string[];
  visited?: boolean;
}

export interface VisitInput {
  tripId?: string | null;
  /**
   * ADR 0002 D3: `{local, placeRef}` for a typed wall clock, a bare
   * `YYYY-MM-DD` when only the day is known, null for "no idea when". A
   * string with a time is only ever a machine instant WITH its offset.
   */
  visitedAt?: LocalTimeInput | string | null;
  orderIdx?: number;
  notes?: string | null;
  rating?: number | null;
  /**
   * Omitted: unchanged on an edit, the trip decides on a create. The kind alone or a detailed key
   * (`builtin:…` | `custom:…`), which the server splits into kind + detail.
   */
  purpose?: string | null;
  /** Edit only: moves the visit to another of the account's places, keeping its id. */
  placeId?: string;
}

export type PlaceSortKey = "name" | "city" | "category" | "visitCount" | "lastVisit" | "createdAt";

export interface PlaceListQuery {
  q?: string;
  category?: string;
  country?: string;
  visited?: boolean;
  tripId?: string;
  /** Only places with a visit that happened in this year (place calendar). */
  year?: number;
  sortBy?: PlaceSortKey;
  sortOrder?: "asc" | "desc";
  limit?: number;
  offset?: number;
}

/** Where a suggested visit date came from — see `GET /places/:id/visit-date-suggestions`. */
export type VisitDateSource = "trip" | "stay" | "flight" | "photo";

export interface VisitDateSuggestion {
  /** `YYYY-MM-DD`, the calendar day at the place. */
  date: string;
  source: VisitDateSource;
  /** Trip or lodging name, or the arrival airport; null for photographs. */
  label: string | null;
  /** Photographs taken at the place that day; null when there were none. */
  photoCount: number | null;
}
