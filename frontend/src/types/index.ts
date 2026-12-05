import type { Lodging, LodgingStay } from "./lodging";
import type { PurposeFields } from "./purpose";
import type { TripRailJourney } from "./rail";
import type { LinkedAlbum } from "./immich";
import type { CabinType, CruiseStop, Port, Ship } from "./cruise";
import type { CruiseTimes, FlightTimes, TripStopTimes, TripTimes } from "./times";
import type { FlightProviderData } from "./flightProviderData";
export type { ObservedWeather } from "./openData";
export interface User {
  id: string;
  username: string;
  isAdmin: boolean;
  /** The SHARED demo account of a public instance — settings the server refuses are explained, not offered. NOT the raw `isDemo` column, which `seedDemoUser` sets on ordinary accounts too (backend utils/sharedDemo.ts). */
  isSharedDemo?: boolean;
  /** The server refuses this account the instance's provider quota (every `isDemo` row — backend middleware/demoGuard.ts `rejectDemoQuota`). */
  providerQuotaRefused?: boolean;
}

export interface Airport {
  id?: number;
  icao?: string;
  iata?: string;
  name?: string;
  city?: string | null;
  country?: string | null;
  lat: number;
  lon: number;
  altitude?: number | null;
  timezone?: string | null;
  isClosed?: boolean;
}

export interface Flight extends FlightProviderData, PurposeFields {
  id: string;
  /** "Aus der Erinnerung" (docs/superpowers/specs/2026-11-22-remembered-facts.md); absent on older servers. */
  provenance?: "recorded" | "remembered" | null;
  rememberedOn?: string | null;
  rememberedNote?: string | null;
  /** The row's version (the bulk edit's `baseVersions`); absent on rows built client-side. */
  updatedAt?: string;
  userId: string;
  airline: string;
  airlineIata?: string;
  airlineIcao?: string;
  operatingAirline?: string;
  operatingAirlineIata?: string;
  operatingAirlineIcao?: string;
  isCodeshare?: boolean;
  flightNumber: string;
  callsign?: string;
  aircraft?: string;
  aircraftRegistration?: string;
  aircraftModeS?: string;
  depIcao?: string;
  depIata?: string;
  depName?: string;
  depLat: number;
  depLon: number;
  arrIcao?: string;
  arrIata?: string;
  arrName?: string;
  arrLat: number;
  arrLon: number;
  departureTime: string | null;
  arrivalTime: string | null;
  // Time-correctness flag set by the backend.
  // 'UTC'       — departureTime/arrivalTime are real UTC instants
  // 'DATE_ONLY' — only the calendar date is real; the time component is a
  //               12:00 placeholder. Display layer must render duration via
  //               coord-based estimate (`getFlightDuration`).
  // 'UNKNOWN'   — neither date nor time is reliable.
  // 'LEGACY_FAKE_UTC' — pre-V1 row stored a local-as-UTC fake; do not trust.
  depTimeSemantics?: "UTC" | "DATE_ONLY" | "UNKNOWN" | "LEGACY_FAKE_UTC";
  arrTimeSemantics?: "UTC" | "DATE_ONLY" | "UNKNOWN" | "LEGACY_FAKE_UTC";
  status: "scheduled" | "flown" | "cancelled" | "historical" | "duplicated";
  notes?: string;
  createdAt: string;
  // Costs, categorization
  price?: number;
  /** ISO 4217 alpha-3 code (EUR, USD, GBP, CHF, INR, JPY, …). */
  currency?: string;
  taxes?: number;
  fees?: number;
  category?: "business" | "private" | "vacation";
  tags?: string[];
  receiptUrl?: string;
  // Extended fields
  seatNumber?: string;
  seatClass?: "economy" | "premium_economy" | "business" | "first";
  boardingGroup?: string;
  gate?: string;
  terminal?: string;
  bookingReference?: string;
  ticketNumber?: string;
  companions?: string[];
  // BP / email-import fields (parser-populated, user-editable)
  baggageAllowance?: string;
  frequentFlyerNumber?: string;
  bookingClassLetter?: string;
  coPassengers?: string[];
  // Route tracking
  actualRoute?: Array<{ lat: number; lon: number; timestamp?: string; country?: string }>;
  overflownCountries?: string[];
  routeDistance?: number;
  routeSource?: "live_tracking" | "historical_aggregation" | "estimated";
  hasLiveTracking?: boolean;
  // Data source tracking
  dataSource?:
    | "manual"
    | "email_import"
    | "boarding_pass_scan"
    | "historical_enrichment"
    | "live_update"
    | "api_lookup"
    | "bulk_import"
    // List imports (imported_fr24, imported_jetlog, …) — the server stores them too.
    | `imported_${string}`;
  lastModifiedBy?: "user" | "auto_update" | "historical_enrichment" | "api";
  enrichmentHistory?: Array<{
    type: string;
    timestamp: string;
    confidence?: number;
    source?: string;
    sourceFlightsCount?: number;
  }>;
  // Phase 3: Actual Times, Delay, CO₂
  actualDeparture?: string;
  actualArrival?: string;
  delayMinutes?: number;
  co2Kg?: number;
  // Computed by backend (timezone-aware)
  durationMinutes?: number;
  tripId?: string | null;
  bookingId?: string | null;
  trip?: { id: string; name: string; color: string } | null;
  // Sonder-Flug (special flights) — flight subtype, see backend schema.
  // null/undefined → standard line flight, the rest of these fields unused.
  specialType?:
    | "sightseeing"
    | "eclipse"
    | "rocket_launch"
    | "zerog"
    | "aurora"
    | "training"
    | "ferry"
    | "test"
    | null;
  eventLat?: number | null;
  eventLon?: number | null;
  eventLabel?: string | null;
  patternLat?: number | null;
  patternLon?: number | null;
  specialData?: Record<string, unknown> | null;
  // Display helpers (populated by backend for enriched flights)
  depCountry?: string | null;
  arrCountry?: string | null;
  depTimezone?: string | null;
  arrTimezone?: string | null;
  times?: FlightTimes; // ADR 0002 phase 4 — read through lib/entityTimes.ts
}

import type { Booking } from "./booking";
export type { Booking, UpdateBookingInput } from "./booking";

export type TripStatus = "planned" | "in_progress" | "completed";
export type TripCategory = "vacation" | "business" | "weekend" | "family" | "other";

export interface TripStop {
  id: string;
  tripId: string;
  orderIdx: number;
  domain: string | null;
  sourceId: string | null;
  title: string;
  description: string | null;
  startDate: string | null;
  endDate: string | null;
  lat: number | null;
  lon: number | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  times?: TripStopTimes;
}

import type { TripJournalEntry } from "./journal";
export type { TripJournalEntry };

export interface TripDayRule {
  recut: boolean;
  startsBeforeCutover: boolean;
}

export interface TripTravelDay {
  n: number;
  m: number;
  /** The traveller's today, `YYYY-MM-DD`. */
  today: string;
  zone: string;
}

export interface Trip {
  id: string;
  /** "Aus der Erinnerung" (docs/superpowers/specs/2026-11-22-remembered-facts.md); absent on older servers. */
  provenance?: "recorded" | "remembered" | null;
  rememberedOn?: string | null;
  rememberedNote?: string | null;
  userId: string;
  name: string;
  description: string | null;
  color: string;
  createdAt: string;
  updatedAt: string;

  // Phase-1 metadata redesign — see migration 20260509120000_trip_metadata.
  // Optional / defaulted on the server. Older rows return defaults.
  startDate: string | null;
  endDate: string | null;
  status: TripStatus;
  category: TripCategory | null;
  tags: string[];
  companions: string[];
  notes: string | null;
  summary: string | null;
  originLabel: string | null;
  destinationLabel: string | null;
  coverImageUrl: string | null;
  /** Non-destructive framing of the cover; null/absent = centred. */
  coverCrop?: import("../lib/coverCrop").CoverCrop | null;
  coverSource?: "manual" | "auto" | null; // who chose the cover; null = predates the column
  icon: string | null;
  countries: string[];
  flightsTruncated?: boolean; // GET /trips: `countries` came from capped flights, may be incomplete
  times?: TripTimes;
  /**
   * "Tag N von M" on the traveller's own calendar (ADR 0004); null when the trip is not under way,
   * absent on an older server (then the list keeps its status pill alone).
   */
  travelDay?: TripTravelDay | null;
  /**
   * Which day cut the trip lives under (ADR 0004): `recut` when the owner re-cut it, and
   * `startsBeforeCutover` when it began before the account's cutover and so can be re-cut. Absent
   * on an older server, where there is no re-cut at all.
   */
  dayRule?: TripDayRule;
  _count?: import("./tripCounts").TripCounts;
  /** Sent by `GET /trips/:id`, and by `GET /trips` with `includeInsights`. */
  cost?: import("./tripCost").TripCost | null;
  bookings?: Booking[];
  flights?: Pick<
    Flight,
    | "id"
    | "depIata"
    | "arrIata"
    | "departureTime"
    | "arrivalTime"
    | "depLat"
    | "depLon"
    | "arrLat"
    | "arrLon"
    // Needed to render each end in ITS airport's zone. Without them the trip
    // timeline fell back to the viewer's clock and disagreed with the flights
    // table by the whole UTC offset.
    | "depTimezone"
    | "arrTimezone"
    | "depTimeSemantics"
    | "arrTimeSemantics"
    // Trip cost counts flights that carry a price but no booking.
    | "price"
    | "currency"
    | "bookingId"
    // The timeline entry expands in place to show the flight without leaving
    // the trip. GET /trips/:id already sends the whole row -- this Pick was
    // simply narrower than the wire, and the fields below were arriving and
    // being discarded.
    | "airline"
    | "flightNumber"
    | "aircraft"
    | "seatNumber"
    | "seatClass"
    | "status"
    | "times"
  >[];
  cruises?: Array<{
    times?: CruiseTimes;
    id: string;
    cruiseLine: string | null;
    startDate: string | null;
    endDate: string | null;
    status: string;
    shipId: number | null;
    // Trip cost counts cruises that carry a price but no booking, exactly as it
    // counts flights; `distanceKm` is the sum of the cruise's computed legs,
    // 0 when the sea router never ran for it.
    price?: number | null;
    currency?: string | null;
    bookingId?: string | null;
    distanceKm?: number;
    // Same story as the flight fields above: GET /trips/:id includes the ship,
    // both ports and every stop (by day): the timeline entry shows the itinerary without a second request.
    ship?: Ship | null;
    shipNameOverride?: string | null;
    routeName?: string | null;
    departurePort?: Port | null;
    arrivalPort?: Port | null;
    stops?: CruiseStop[];
    cabinType?: CabinType | null;
    cabinNumber?: string | null;
  }>;
  stops?: TripStop[];
  journalEntries?: TripJournalEntry[];
  photos?: TripPhoto[];
  photoCount?: number; // true total; `photos` is server-capped (forgejo#381)
  /** A stay linked to this trip via `LodgingStay.tripId` — always includes its `lodging` (GET /trips/:id). */
  lodgingStays?: (LodgingStay & { lodging: Lodging })[];
  /** Train rides (departure order) and car rentals (pickup order) linked to this trip. */
  railJourneys?: TripRailJourney[];
  /** Bus rides linked to this trip, in departure order (forgejo#180). */
  busJourneys?: import("./bus").TripBusJourney[];
  ferryJourneys?: import("./ferry").TripFerryJourney[];
  rentalBookings?: import("./rental").TripRental[];
  immichAlbums?: LinkedAlbum[];
}

export interface TripPhoto {
  id: string;
  url: string;
  caption: string | null;
  takenAt: string | null;
  sortIdx: number;
  mimetype: string;
  sizeBytes: number;
  createdAt: string;
}

export interface FlightInput {
  /** When online check-in opens, on the departure airport's clock (forgejo#285); null clears. */
  onlineCheckInOpensAt?: { local: string; zone?: string } | string | null;
  /**
   * Set when the flight arrives from an import — a booking mail, a boarding
   * pass, a file. The server derives the provenance key from it; what counts
   * as "the same flight" is a rule about the data, not one each client should
   * restate.
   */
  importBatchId?: string | null;
  /** For the nullable fields in this interface: `null` clears the stored
   *  value on update; `undefined` leaves it alone. */
  airline?: string | null;
  airlineIata?: string;
  airlineIcao?: string;
  operatingAirline?: string | null;
  operatingAirlineIata?: string;
  operatingAirlineIcao?: string;
  isCodeshare?: boolean;
  flightNumber?: string | null;
  callsign?: string;
  aircraft?: string | null;
  aircraftRegistration?: string;
  aircraftModeS?: string;
  departure: Airport;
  arrival: Airport;
  // Canonical-UTC submission contract: send local wall-clock + IANA timezone
  // and let the server build the real UTC instant via fromZonedTime().
  // Format: "YYYY-MM-DDTHH:mm" (no TZ suffix, no seconds required).
  departureLocal?: string;
  depTimezone?: string | null;
  arrivalLocal?: string;
  arrTimezone?: string | null;
  /** null clears a stored actual time on update (delay resets with it). */
  actualDepartureLocal?: string | null;
  actualDepartureTz?: string;
  actualArrivalLocal?: string | null;
  actualArrivalTz?: string;
  // Match Flight's broader enum so Partial<Flight> assigns into
  // Partial<FlightInput> without a cast. The backend schema only accepts
  // UTC / DATE_ONLY / UNKNOWN — sending LEGACY_FAKE_UTC will 400, which is
  // intentional (it's a backend-only marker that should never be re-sent).
  depTimeSemantics?: "UTC" | "DATE_ONLY" | "UNKNOWN" | "LEGACY_FAKE_UTC";
  arrTimeSemantics?: "UTC" | "DATE_ONLY" | "UNKNOWN" | "LEGACY_FAKE_UTC";
  /** A historical date known only to the year or month (forgejo#256). */
  datePrecision?: "year" | "month";
  status?: "scheduled" | "flown" | "cancelled" | "historical" | "duplicated";
  dataSource?:
    | "manual"
    | "email_import"
    | "boarding_pass_scan"
    | "historical_enrichment"
    | "live_update"
    | "api_lookup"
    | "bulk_import";
  notes?: string | null;
  // Extended fields
  seatNumber?: string | null;
  /** `null` clears the stored value on update; `undefined` leaves it alone. */
  seatClass?: "economy" | "premium_economy" | "business" | "first" | null;
  boardingGroup?: string | null;
  gate?: string | null;
  terminal?: string | null;
  bookingReference?: string | null;
  ticketNumber?: string | null;
  price?: number | null;
  /** ISO 4217 alpha-3 code (EUR, USD, GBP, CHF, INR, JPY, …). */
  currency?: string;
  taxes?: number | null;
  fees?: number | null;
  /** `null` clears the stored value on update; `undefined` leaves it alone. */
  category?: "business" | "private" | "vacation" | null;
  tags?: string[];
  companions?: string[];
  receiptUrl?: string | null;
  baggageAllowance?: string | null;
  frequentFlyerNumber?: string | null;
  bookingClassLetter?: string | null;
  coPassengers?: string[];
  // Sonder-Flug (special flights) — see Flight interface
  specialType?:
    | "sightseeing"
    | "eclipse"
    | "rocket_launch"
    | "zerog"
    | "aurora"
    | "training"
    | "ferry"
    | "test"
    | null;
  eventLat?: number | null;
  eventLon?: number | null;
  eventLabel?: string | null;
  patternLat?: number | null;
  patternLon?: number | null;
  specialData?: Record<string, unknown> | null;
}

export interface ParsedBooking {
  airline?: string;
  flightNumber?: string;
  departureCode?: string;
  arrivalCode?: string;
  departureTime?: string;
  arrivalTime?: string;
  pnr?: string;
  seat?: string;
  terminal?: string;
  gate?: string;
  price?: string;
  currency?: string;
  aircraft?: string;
  seatClass?: string;
  bookingReference?: string;
  ticketNumber?: string;
  boardingGroup?: string;
  taxes?: string;
  fees?: string;
  // Phase 1: New fields
  baggageAllowance?: string;
  frequentFlyerNumber?: string;
  bookingClassLetter?: string;
  onlineCheckInOpensAt?: string; // "YYYY-MM-DDTHH:mm", departure clock (forgejo#285)
  coPassengers?: string[];
  parserTemplate?: string;
  parserConfidence?: number;
  airlineNotice?: string; // Transient: not persisted to DB, UI-only notice when no template found
  // Field names that the parser inferred — assigned a value the source did not state
  // explicitly (e.g. picked a year for a date that omitted it). Surfaced as a
  // "please verify" badge in the import-review UI. Not persisted.
  inferredFields?: string[];
  missing?: string[];
  fieldSources?: Partial<
    Record<
      | "flightNumber"
      | "departureCode"
      | "arrivalCode"
      | "departureTime"
      | "arrivalTime"
      | "pnr"
      | "aircraft"
      | "seat"
      | "terminal"
      | "gate",
      "template" | "llm" | "empty"
    >
  >;
}

export interface FlightLookupResult {
  airline?: string;
  flightNumber?: string;
  aircraft?: string;
  departure?: Airport;
  arrival?: Airport;
  departureTime?: string;
  arrivalTime?: string;
}

export interface FlightFilters {
  airline?: string | string[];
  flightNumber?: string;
  departureAirport?: string;
  arrivalAirport?: string;
  fromDate?: string;
  toDate?: string;
  status?:
    | "scheduled"
    | "flown"
    | "cancelled"
    | "historical"
    // `duplicated` is a real state the logbook's status filter offers, and it
    // was missing from the single-value arm while the array arm carried it.
    | "duplicated"
    | Array<"scheduled" | "flown" | "cancelled" | "historical" | "duplicated">;
  category?: "business" | "private" | "vacation";
  tags?: string[];
  minPrice?: number;
  maxPrice?: number;
  limit?: number;
  offset?: number;
  /** Free text over flight number, carrier name and codes, both airport codes and both airport names. */
  q?: string;
  /** The whole carrier name, where `airline` above is a substring match. */
  airlineExact?: string;
  /** Only the flights this frequent-flyer card counts (resolved on the server). */
  membershipId?: string;
  /** A trip id, or `with` / `without`. */
  tripId?: string;
  /** One of the eight special-flight types, or `standard` / `special`. */
  specialType?: string;
  /** Calendar year of the departure, in UTC. */
  year?: number;
  /** Calendar month of the departure (1-12), in UTC. */
  month?: number;
  sort?: "departureTime" | "airline" | "status" | "duration" | "price" | "route";
  order?: "asc" | "desc";
  // Frontend-only filter to hide infrequent routes on the globe; never sent to backend
  minRouteCount?: number;
}

export interface Stats {
  totalFlights: number;
  totalDistance: number;
  totalFlightTime: number;
  avgDistance: number;
  byStatus: Record<string, number>;
  byAirline: Record<string, number>;
  totalCost?: number;
  byCategory?: Record<string, number>;
}

export interface Route {
  route: string;
  count: number;
  departure: Airport;
  arrival: Airport;
  distance: number;
}

export interface GeoJSONFeature {
  type: "Feature";
  properties: {
    id: string;
    airline: string;
    flightNumber: string;
    callsign?: string;
    aircraft?: string;
    departureAirport: {
      icao?: string;
      iata?: string;
      name?: string;
      /** ISO 3166-1 alpha-2 country code (from /geo enrichment) — drives
       *  the flag in the map overlays. */
      country?: string | null;
      /** City the airport serves (from /geo enrichment). */
      city?: string | null;
      lat?: number;
      lon?: number;
    };
    arrivalAirport: {
      icao?: string;
      iata?: string;
      name?: string;
      country?: string | null;
      city?: string | null;
      lat?: number;
      lon?: number;
    };
    departureTime: string | null;
    arrivalTime: string | null;
    status: string;
    /** Trip this flight belongs to, if any. Exposed by the /geo endpoint
     *  so cross-domain journey mode can group flights + cruises by trip. */
    tripId?: string | null;
    category?: "business" | "private" | "vacation";
    tags?: string[];
    price?: number;
    /** ISO 4217 alpha-3 code (EUR, USD, GBP, CHF, INR, JPY, …). */
    currency?: string;
    taxes?: number;
    fees?: number;
    distance: number;
    /**
     * Carried by the SELECTED row rather than by /geo: the endpoint does not
     * send these three, but the card shows them for a selection, which always
     * has the store row beside it (`withSelectedFlights`). Optional because a
     * feature the map merely draws has none.
     */
    co2Kg?: number;
    seatClass?: string;
    durationMinutes?: number;
    /** Recorded track (forgejo#312) as `FlightTrackPieces`, merged in only while the map option is on. */
    recordedTrack?: Record<"solid" | "gaps", Array<Array<[number, number]>>>;
  };
  geometry: {
    type: "LineString";
    coordinates: [number, number][];
  };
}

export interface GeoJSONFeatureCollection {
  type: "FeatureCollection";
  features: GeoJSONFeature[];
}

export interface FunStats {
  timezoneHopper: number;
  earlyBird: number;
  afternoon: number;
  nightOwl: number;
  weekendWarrior: number;
  weekendPercentage: number;
  loyaltyScore: number;
  mostUsedAirline: string | null;
  shortHaulKing: number;
  longHaulPilot: number;
  fastestDay: string | null;
  fastestDayFlights: number;
  co2FootprintKg: number;
  co2InElephants: number;
  milestoneYear: number | null;
  milestoneYearFlights: number;
  routeMaster: string | null;
  routeMasterCount: number;
}

export interface BusinessStats {
  /** Null when nothing priced can be divided (forgejo#256) — unknown, never 0. */
  costPerKm: number | null;
  costPerHour: number | null;
  /** Null when no counted flight carries a price (forgejo#83). */
  totalCost: number | null;
  /** Flights in an unsplit package, left out of every cost figure (forgejo#430); optional — older servers. */
  packagedFlights?: number;
  totalDistance: number;
  seatClassDistribution: Record<string, number>;
  mostCommonCategory: string | null;
  airportDiversity: number;
  avgFlightDuration: number | null;
  busiestMonth: string | null;
  busiestMonthFlights: number;
  categoryDistribution: Record<string, number>;
}

export interface UniqueStats {
  timeTravelIndex: number;
  equatorCrossings: number;
  arcticFlights: number;
  oceanCrossings: number;
  highestAirport: {
    code: string;
    name: string;
    altitude: number;
  } | null;
  northernmost: {
    lat: number;
    code: string;
  } | null;
  southernmost: {
    lat: number;
    code: string;
  } | null;
  longestTravelChain: number;
  fastestRoute: {
    route: string;
    speed: number;
  } | null;
  mostCountriesInDay: number;
  mostCountriesDate: string | null;
  hemisphereHops: number;
  dateLineCrossings: number;
  continentalExplorer: number;
  continents: string[];
  tropicsTraveler: number;
  eastWestBalance: {
    eastward: number;
    westward: number;
    ratio: number;
  };
  sameDayFlights: number;
  midnightFlights: number;
  seasonalExplorer: boolean;
  seasonsCount: number;
  internationalVsDomestic: {
    international: number;
    domestic: number;
    ratio: number;
  };
  longestLayover: {
    hours: number;
    from: string;
    to: string;
  } | null;
  shortestLayover: {
    hours: number;
    from: string;
    to: string;
  } | null;
  roundTripMaster: number;
}

export interface AirportStats {
  airportCount: number;
  countryCount: number;
  continentCount: number;
  /** The denominator the server counts against — never hard-code it here (forgejo#87). */
  continentTotal: number;
  topAirports: Array<{
    code: string;
    name: string | null;
    country: string | null;
    visits: number;
  }>;
  rarestAirports: Array<{
    code: string;
    name: string | null;
    country: string | null;
  }>;
  /** How many airports were visited exactly once (forgejo#256); the list is five of them. */
  rarestAirportsTotal: number;
  newThisYear: Array<{
    code: string;
    name: string | null;
    country: string | null;
    firstVisitDate: string;
  }>;
  /** The year `newThisYear` is about — today's year in the profile zone (forgejo#256). */
  newThisYearYear: number;
  farthestFromHome: {
    code: string;
    name: string | null;
    country: string | null;
    distanceKm: number;
    homeCode: string;
  } | null;
  topCountries: Array<{ country: string; count: number }>;
  continentDistribution: Record<string, number>;
}

export interface SeatStats {
  windowCount: number;
  middleCount: number;
  aisleCount: number;
  unknownCount: number;
  noSeatCount: number;
  frontCount: number;
  middleZoneCount: number;
  backCount: number;
  mostCommonSeat: string | null;
  seatClassDistribution: Record<string, number>;
  avgRowNumber: number | null;
}

export type { ParseLogAirlineStat, ParseLogStats, PromoteCorrectionsResult } from "./parseLogs";

export interface AirlineRankingItem {
  airline: string;
  count: number;
  percentage: number;
  /** IATA code resolved by the catalogue; absent when nothing matches. The API
   *  has carried it since 2.5.0 — this side simply never declared it, so the
   *  card could not render what the endpoint was already sending. */
  iata?: string;
  /**
   * The canonical `airlineGroupKey` identity ("iata:LH", "name:some carrier")
   * this row folds — always present. The evidence panel addresses a ranking
   * row by this, never by `airline` (a display label): the API has carried
   * it since the evidence resolvers landed (`routes/stats.ts`), this side
   * simply never declared it either.
   */
  key: string;
}

export interface AirlineRankingResponse {
  airlines: AirlineRankingItem[];
  /** Flights that carry an airline — the denominator of every percentage. */
  total: number;
  /** Flights with no airline at all. They used to be ranked as a carrier
   *  called "Unknown" and to sit in the denominator, diluting every real
   *  airline's share. Reported so the gap can be named instead. */
  flightsWithoutAirline?: number;
}

export interface CountryStat {
  country: string;
  count: number;
}

export interface CountryStatsResponse {
  /** Display vocabulary, ranked by flight count. */
  countries: CountryStat[];
  total: number;
  /** Counting vocabulary: lifetime departure countries as ISO alpha-2, so the
   *  cross-domain KPI can union them with the port catalogue without counting
   *  "Germany" and "DE" twice. Optional — an older backend omits it. */
  countriesIso?: string[];
  /** Departure countries keyed by year (the year on the clock at the
   *  departure airport), same ISO vocabulary. Optional so an older backend
   *  still parses. */
  byYear?: Record<string, string[]>;
}

export * from "./achievement";
export * from "./cruise";
export * from "./catalogue";
export * from "./aircraft";
export * from "./flightFacets";
