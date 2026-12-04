/**
 * A trip suggestion as `GET /api/v1/trip-suggestions` sends it — the shape of
 * `TripSuggestion` in `backend/src/services/tripSuggestions/types.ts`.
 */

export type TripSuggestionKind = "new_trip" | "assign" | "extend" | "place_visit";

/** A day tour joins the trip it happened on (owner decision 2026-09-26). */
export type TripSuggestionDomain =
  | "flight"
  | "rail"
  | "bus"
  | "ferry"
  | "rental"
  | "cruise"
  | "lodging"
  | "place"
  | "roadtrip"
  | "tour";

export interface TripSuggestionMember {
  /** `domain:id` — what an accept names to keep a member. */
  key: string;
  domain: TripSuggestionDomain;
  id: string;
  label: string;
  /** Airline, operator, provider or cruise line; absent for stays, places, tours and older servers. */
  operator?: string;
  /** A flight's airline code. */
  airlineIata?: string;
  startDay: string;
  endDay: string;
  planned: boolean;
}

export interface TripSuggestion {
  id: string;
  kind: TripSuggestionKind;
  /** Local calendar days, YYYY-MM-DD. */
  startDay: string;
  endDay: string;
  nights: number | null;
  planned: boolean;
  destination: string | null;
  signals: Array<"pnr" | "home_loop" | "continuity" | "package">;
  /** Entries whose place had no known zone — their day may be one off. */
  zoneUnknown: number;
  members: TripSuggestionMember[];
  trip?: { id: string; name: string; startDay: string | null; endDay: string | null };
  newSpan?: { startDay: string; endDay: string };
  place?: { id: string; name: string };
  anchor?: { key: string; domain: TripSuggestionDomain; label: string; tripId: string | null };
  distanceM?: number;
  /** A dismissed proposal over these days came back because it grew past double ("erweitert"). */
  expanded?: true;
  /** Proposed as a business trip (every anchor member business, or backed and nothing else). */
  purpose?: "business";
  /** Business class only (spec 2026-12-01): the suggested name, built in the account's language. */
  name?: string;
  /** Business class only: the calendar events and plugin visits that back it. */
  evidence?: { calendar: number; plugin: number };
  visitTypes?: string[];
  /** The customers of the backing visits — on the card only, never in the name. */
  customers?: string[];
  /** Backed customer days beside an entry that is not business: no category preset. */
  mixed?: true;
  /** Only in the "Alle anzeigen" list: a place-only link older than a year, never an open card. */
  older?: true;
  /** Calendar-backed cards: the days with their business events and the entries it attaches. */
  calendarDays?: TripCalendarDay[];
}

/** One day of a card's calendar strip (contract 2026-12-05, from the server's evidence cache). */
export interface TripCalendarDay {
  day: string;
  events: Array<{
    title: string;
    calendar: string;
    allDay: boolean;
    /** Local "HH:mm" in the profile zone; null for an all-day event. */
    from: string | null;
    until: string | null;
  }>;
  /** Events of the day beyond the six listed. */
  more: number;
  visits: Array<{ key: string; domain: TripSuggestionDomain; label: string }>;
}

/** Cards the account's purpose switches hide, counted (spec 2026-12-01). */
export interface TripSuggestionHidden {
  business: number;
  private: number;
  noEvidence: number;
}

/** How the server knew where home was — `missing` limits what it can propose. */
export type TripSuggestionHome = "history" | "estimated" | "missing";

export interface TripSuggestionList {
  suggestions: TripSuggestion[];
  total: number;
  /** Place-only links older than a year, kept out of the open cards (absent on older servers). */
  older?: number;
  /** null while the account has trip suggestions switched off (forgejo#306). */
  home: TripSuggestionHome | null;
  truncated: boolean;
  /** The account switched trip suggestions off: nothing was computed (forgejo#306). */
  disabled?: boolean;
  /** Absent while switched off. */
  hidden?: TripSuggestionHidden;
  /** Whether the account can back a business trip: a calendar business rule, a plugin. */
  workSetup?: {
    calendarBusinessRule: boolean;
    plugin: boolean;
    /** The calendar could not be read (yet): business evidence is unknown, not none. */
    calendarUnavailable?: "pending" | "readFailed" | null;
  };
}

export interface TripSuggestionEdits {
  name?: string;
  startDay?: string;
  endDay?: string;
  memberKeys?: string[];
  visitDay?: string;
}

export interface TripSuggestionAccepted {
  tripId: string | null;
  placeVisitId: string | null;
  linked: number;
}
