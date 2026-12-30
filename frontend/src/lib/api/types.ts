import type { DomainKey } from "../../shared/domains";
import type { WorkshopDomain } from "../../shared/annotationLabels";
import type { ParsedBooking } from "../../types";
import type { CountryTier } from "../../types/passport";

// ==================== Shared / Reusable Interfaces ====================

/** Provider availability metadata (used in parser provider endpoints) */
export interface ProviderAvailabilityMetadata {
  model?: string;
  models?: string[];
  version?: string;
  [key: string]: unknown;
}

/** Provider availability entry */
export interface ProviderAvailability {
  available: boolean;
  reason?: string;
  metadata?: ProviderAvailabilityMetadata;
}

/** Parser correction result entry (flight-level data submitted for feedback) */
export interface ParserCorrectionEntry {
  flightNumber?: string;
  departureCode?: string;
  arrivalCode?: string;
  departureTime?: string;
  arrivalTime?: string;
  seat?: string;
  seatClass?: string;
  gate?: string;
  terminal?: string;
  airline?: string;
  bookingReference?: string;
  ticketNumber?: string;
  boardingGroup?: string;
}

/** Parser correction submission payload */
export interface ParserCorrectionPayload {
  sourceType: "email" | "boardingpass";
  provider: string;
  originalResult: ParserCorrectionEntry[];
  correctedResult: ParserCorrectionEntry[];
  originalData?: {
    subject?: string;
    text?: string;
    html?: string;
  };
}

/** Parse result for boarding pass */
/** One step of reading a boarding pass, as the server reports it (2026-11-22). */
export interface BoardingPassStage {
  stage: "barcode" | "ocr" | "parser" | "lookup" | "llm";
  status: "ok" | "partial" | "failed" | "skipped";
  /** Stable code — mapped to copy in `components/boardingPass/stageCopy.ts`. */
  code: string;
  count?: number;
  fields?: string[];
}

export interface BoardingPassParseResult {
  flight: ParsedBooking;
  /** Every pass on the image; older servers send only `flight`. */
  flights?: ParsedBooking[];
  stages?: BoardingPassStage[];
  enriched?: boolean;
  provider?: string;
  confidence?: number;
}

/** Parse result for email/email file */
export interface EmailParseResult {
  flights: ParsedBooking[];
  provider?: string;
  subject?: string;
  text?: string;
  html?: string;
  airlineNotice?: string | null;
  /** Nothing found AND the configured AI parser could not be asked. */
  llmUnreachable?: boolean;
  /** Train and bus segments sold inside the booking — not flights (owner ruling 2026-11-05). */
  surfaceBookings?: import("../../types/rail").RailImportBooking[];
}

/** Generic message response */
export interface MessageResponse {
  message: string;
}

/** Generic success response */
export interface SuccessResponse {
  success: boolean;
  message: string;
}

/** API key test response */
export interface ApiKeyTestResponse {
  success: boolean;
  /** English diagnostic fallback — render messageKey's translation when set (#260). */
  message: string;
  /** Stable outcome identifier, translated via settings:apiKeyTest.<key>. */
  messageKey?: string;
  /** Interpolation values for messageKey (e.g. { status }). */
  messageParams?: Record<string, string | number>;
  details?: Record<string, unknown>;
}

// ==================== Settings Interfaces ====================

export interface AutoUpdateSettings {
  enabled: boolean;
  requireApproval: boolean;
  expiryHours: number;
}

export interface HistoricalEnrichmentSettings {
  enabled: boolean;
  minConfidence: number;
  maxPerDay: number;
}

export interface UserSettings {
  profile?: {
    username?: string;
    email?: string;
    profilePicture?: string;
  };
  display?: {
    theme?: string;
    language?: string;
    timezone?: string;
    dateFormat?: string;
    timeFormat?: string;
  };
  units?: {
    distanceUnit?: string;
    weightUnit?: string;
    airlineLogoStyle?: string;
    currency?: string;
  };
  defaults?: {
    flightStatus?: string;
    seatClass?: string;
    favoriteAirline?: string;
    flightCategory?: string;
  };
  notifications?: {
    flightReminder?: string;
  };
  autoUpdate?: AutoUpdateSettings;
  historicalEnrichment?: HistoricalEnrichmentSettings;
  enabledDomains?: DomainKey[];
  /** The domain keys this client knows; sent with `enabledDomains` (see `settingsApi`). */
  knownDomains?: DomainKey[];
  whatsNewSeenVersion?: string;
  /** ISO 4217 alpha-3 code. The user's real base currency (see `UserSettings.baseCurrency`
   * on the backend) — used to convert/aggregate money figures like lodging spend. Distinct
   * from `units.currency`, a separate display preference. */
  baseCurrency?: string;
  /** Silent trip auto-creation during flight import (default true). */
  autoCreateTrips?: boolean;
  /** Inbox trip suggestions on/off (forgejo#306, default on). Off, nothing is computed. */
  tripSuggestions?: {
    enabled?: boolean;
    quietDays?: number;
    /** No trip suggestion about days before this one (`YYYY-MM-DD`); null lifts the cut-off. */
    notBefore?: string | null;
    purposes?: TripPurposes;
  };
  /**
   * Inbox Dawarich stay suggestions (forgejo#306). `enabled` (default on) gates
   * the scan itself; `immichEvidence` and `llmPlaceClassification` are read by
   * the stay place identification of forgejo#305.
   */
  staySuggestions?: {
    enabled?: boolean;
    immichEvidence?: boolean;
    llmPlaceClassification?: boolean;
  };
  /** Whether the server stores the app's trip positions (forgejo#316). */
  tripRecording?: { enabled?: boolean };
  /** Whether the inbox asks what a day segment was; default off (owner, 2026-12-03). */
  journeySuggestions?: { enabled?: boolean };
  /**
   * The account's TravPlan switch (owner, 2026-10-27), and — settings v3 —
   * whether AI proposals and weather forecasts work inside its plans.
   */
  travPlan?: { enabled?: boolean; ai?: boolean; weather?: boolean };
  /**
   * The currency amounts are SHOWN in (settings v3). Equals `baseCurrency` until
   * chosen, and never changes what sums are converted into: that stays `baseCurrency`.
   */
  displayCurrency?: string | null;
  /** The colour of a new trip; null = automatic (forgejo#321). */
  tripDefaults?: { color?: string | null };
  /** Whether sea days count in the cruise day total (forgejo#321). */
  cruiseSeaDays?: { counted?: boolean };
  /** Whether the server takes the app's flight recording (forgejo#321). */
  liveTracking?: { enabled?: boolean };
  /** What a bahn.de import starts U-Bahn/tram and bus legs as (2026-10-23). */
  railImport?: { localTransit?: "skip" | "rail"; bus?: "skip" | "bus" };
  /**
   * Which evidence tier the country headline counts from, for this user, or
   * `null` when they follow the instance default. Writable through
   * PUT /settings; sending an explicit `null` clears the override.
   */
  countryThreshold?: CountryTier | null;
  /**
   * ISO 3166-1 alpha-2 home country, or `null` when not set. Orders booking
   * templates home market first and never filters them; `null` clears it.
   */
  homeCountry?: string | null;
  /**
   * How much of the settings surface this account sees (forgejo#321):
   * "standard" hides tuning and plumbing, "expert" shows everything.
   */
  settingsLevel?: "standard" | "expert";
  /**
   * The instance default for the same setting — READ-ONLY, like
   * `betaFeaturesEnabled` below. Served so the UI can NAME what applies while
   * the user has not chosen; PUT /settings ignores it.
   */
  instanceCountryThreshold?: CountryTier;
  /** Read-only: does this account have any track evidence? See spec §3.4c. */
  hasCountryTracks?: boolean;
  /**
   * Instance-level beta gate — READ-ONLY. Served by GET /settings for
   * convenience; PUT /settings ignores it (Zod strips it server-side). Only
   * an admin can write it, via PUT /admin/instance-settings.
   */
  betaFeaturesEnabled?: boolean;
  /** Instance open data switch — READ-ONLY here, like `betaFeaturesEnabled`. */
  openDataEnabled?: boolean;
  [key: string]: unknown;
}

// ==================== Training Interfaces ====================

export interface TrainingDataEntry {
  id: string;
  type: "email" | "boarding_pass" | "screenshot";
  /**
   * Which KIND of document this sample is, classified on upload and
   * correctable by the user — forgejo#124 phase 6. `type` beside it is the
   * medium, and never answered this.
   */
  domain?: WorkshopDomain;
  status: "pending" | "trained" | "failed";
  annotations?: Record<string, unknown>;
  extractedData?: unknown[];
  extractedDataCount?: number;
  tags?: string[];
  createdAt: string;
  updatedAt?: string;
  filename?: string;
  fileSize?: number;
}

export interface TrainingUploadResult {
  id: string;
  type: string;
  status: string;
  domain?: WorkshopDomain;
  message?: string;
}

/**
 * Why no template came out of an annotation, when none did.
 *
 * Abstention is a result: cruise and place have no reader that could run a
 * derived template, and a lodging mail can be annotated too thinly to build
 * one from. The page renders the reason — `parser:derivation.cannot.<reason>`
 * — instead of a silent nothing.
 */
export type TemplateDerivation =
  | { status: "derived"; templateId: string; domain: WorkshopDomain }
  | { status: "abstained"; domain: WorkshopDomain; reason: string }
  | { status: "failed"; reason: string };

export interface TrainingAnnotationResult {
  success: boolean;
  message?: string;
  templateId?: string;
  derivation?: TemplateDerivation;
}

/** One side of a workshop preview — its own sample, or the held-out one. */
export interface TemplatePreviewSide {
  sampleId: string;
  filename: string | null;
  result: {
    matched: boolean;
    fields: Array<{ name: string; value: string }>;
    confidence: number | null;
  };
}

export interface TemplatePreviewResult {
  templateId: string;
  domain: WorkshopDomain;
  own: TemplatePreviewSide | null;
  heldOut: TemplatePreviewSide | null;
  heldOutReason: "noSecondSample" | null;
  canActivate: boolean;
  /** Fingerprint of the rules this proof is about — re-deriving voids it. */
  patternsHash: string;
}

// ==================== Pending Updates Interfaces ====================

export interface FlightUpdateChange {
  field: string;
  type: "added" | "removed" | "changed";
  oldValue: string | number | boolean | null | undefined;
  newValue: string | number | boolean | null | undefined;
}

export interface PendingUpdateFlightRef {
  id: string;
  flightNumber: string | null;
  airline: string | null;
  departureTime: string;
  arrivalTime: string;
  depIata: string | null;
  arrIata: string | null;
}

/** `pendingUpdates/statisticsImpact` on the server: km and minutes, after − before. */
export interface StatisticsImpact {
  distance?: { before: number; after: number; change: number };
  flightTime?: { before: number; after: number; change: number };
  [key: string]: unknown;
}

/** Set by the historical enrichment job; absent on a live provider's proposal. */
export interface PendingUpdateMetadata {
  isHistoricalEnrichment?: boolean;
  enrichmentMode?: "full" | "slim";
  confidence?: number;
  sourceFlightsCount?: number;
}

/** Flight update data for pending updates (key-value pairs of flight fields) */
export type FlightUpdateData = Record<string, string | number | boolean | null | undefined>;

export interface PendingUpdate {
  id: string;
  flightId: string;
  userId: string;
  status: "pending" | "applied" | "rejected" | "expired" | "edited" | "superseded";
  originalData: FlightUpdateData;
  proposedData: FlightUpdateData;
  editedData?: FlightUpdateData;
  changes: FlightUpdateChange[];
  editedChanges?: FlightUpdateChange[];
  apiSource: string;
  fetchedAt: string;
  expiresAt: string;
  appliedAt?: string;
  rejectedAt?: string;
  editedAt?: string;
  statisticsImpact?: StatisticsImpact;
  metadata?: PendingUpdateMetadata | null;
  flight?: PendingUpdateFlightRef;
}

// ==================== Log / Feedback Interfaces ====================

// The log area's shapes live in `shared/logContract.ts`.

export interface ParserFeedbackEntry {
  id: string;
  userId: string;
  createdAt: string;
  payload: Record<string, unknown>;
}

// ==================== Backup Interfaces ====================

export interface BackupMetadata {
  dbSize?: number;
  filesSize?: number;
  tables?: Record<string, number>;
  version?: string;
  [key: string]: unknown;
}

export interface BackupEntry {
  id: string;
  type: string;
  status: string;
  backupPath: string;
  dbBackupPath: string | null;
  filesBackupPath: string | null;
  size: string;
  retentionDays: number;
  startedAt: string | null;
  completedAt: string | null;
  errorMessage: string | null;
  metadata: BackupMetadata | null;
  syncedToCloud: boolean;
  cloudSyncAt: string | null;
  cloudSyncError: string | null;
  createdAt: string;
  updatedAt: string;
  fileExists?: boolean;
}

// ==================== Export Data Interface ====================

export interface ExportAllDataResponse {
  users: Array<Record<string, unknown>>;
  flights: Array<Record<string, unknown>>;
  achievements: Array<Record<string, unknown>>;
  settings: Array<Record<string, unknown>>;
  exportedAt: string;
  version: string;
}

// ==================== Email Notification Interfaces ====================

export interface SmtpConfigInput {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
  fromEmail: string;
  fromName: string;
  enabled: boolean;
}

export interface SmtpConfigResponse {
  configured?: boolean;
  host?: string;
  port?: number;
  secure?: boolean;
  username?: string;
  password?: string;
  fromEmail?: string;
  fromName?: string;
  enabled?: boolean;
}

export type ReminderDomain =
  "flight" | "cruise" | "rail" | "bus" | "ferry" | "lodging" | "rental" | "roadtrip" | "poi";
export type ReminderChannel = "app" | "mail" | "both";

export interface ReminderDomainPrefs {
  enabled: boolean;
  /** Integers 1-168, sorted descending; the presets 24 and 2 plus at most one custom value. */
  leadHours: number[];
  channel: ReminderChannel;
}

export interface NotificationPreferences {
  notificationEmail: string | null;
  /** Legacy, derived by the server from `domains`; the page never writes them. */
  notifyBefore24h: boolean;
  notifyBefore2h: boolean;
  domains: Record<ReminderDomain, ReminderDomainPrefs>;
  mail: { available: boolean; reason: "no_email" | null };
  push: {
    available: boolean;
    reason: "no_relay" | "no_device_token" | "token_rejected" | null;
  };
}

/** What a PUT accepts: any subset of the six domains, each with any subset of its fields. */
export interface NotificationPreferencesPatch {
  notificationEmail?: string | null;
  domains?: Partial<Record<ReminderDomain, Partial<ReminderDomainPrefs>>>;
}

// ==================== Stats-specific Types ====================

/** Full summary stats shape returned by /stats/summary */
export interface SummaryStats {
  totalFlights: number;
  totalDistance: number;
  totalFlightTime: number;
  flightTimeEstimatedCount?: number;
  avgDistance: number;
  byStatus: Record<string, number>;
  byAirline: Record<string, number>;
  /**
   * Null when no flight in the window carries a price (forgejo#83) — the
   * server abstains rather than report a free year as "0 €".
   */
  totalCost: number | null;
  totalCostCurrency: string;
  /** What could not be converted, in the currency it was paid in (#267). */
  totalCostUnconverted: Record<string, number>;
  /** Countable flights in the window with neither a price nor a priced booking. */
  unpricedFlights: number;
  /** Flights in an unsplit package, left out of the cost (forgejo#430); optional — older servers. */
  packagedFlights?: number;
  byCategory: Record<string, number>;
}

/** Response when compareYear is also provided */
export interface SummaryCompareResponse {
  current: SummaryStats;
  compare: SummaryStats;
}

export type SummaryResponse = SummaryStats | SummaryCompareResponse;

export interface SummaryParams {
  fromDate?: string;
  toDate?: string;
  year?: number;
  compareYear?: number;
  /** "Nur belegte": leave out flights entered from memory (`remembered`). */
  onlyRecorded?: boolean;
}

// ==================== Timeseries Types ====================

export interface TimeseriesPoint {
  period: string; // "YYYY-MM" | "YYYY"
  count: number;
  distanceKm: number;
  durationMin: number;
}

export interface TimeseriesTotals {
  count: number;
  distanceKm: number;
  durationMin: number;
}

export interface TimeseriesResponse {
  domain: "flight" | "cruise";
  granularity: "month" | "year";
  window: { from: string; to: string };
  series: TimeseriesPoint[];
  current: TimeseriesTotals;
  previous: TimeseriesTotals;
}

export interface TimeseriesParams {
  domain?: "flight" | "cruise";
  granularity?: "month" | "year";
  window?: "rolling12m" | "year" | "all";
  year?: number;
  fromDate?: string;
  toDate?: string;
}

// ==================== Airport Interface ====================

export interface Airport {
  id?: number;
  iata?: string;
  icao?: string;
  name: string;
  city?: string;
  country?: string;
  lat: number;
  lon: number;
  altitude?: number;
  timezone?: string;
  /** True if the airport is permanently closed (e.g. Berlin Tegel TXL). */
  isClosed?: boolean;
  /** Manually added via the admin master-data page (#191); survives re-seeds. */
  isUserAdded?: boolean;
}

// ==================== Template Interfaces ====================

export interface TemplateStatusEntry {
  iata: string;
  airline: string;
  version: string;
  source: "builtin" | "cached";
}

/** Why a repository template is not in use — `services/parsers/templates/v2/status.ts`. */
export type V2RejectionReason = "fetch_failed" | "invalid" | "tests_failed" | "needs_newer_app";

export interface V2TemplateStatusEntry {
  /** `<domain>:<slug>`, or `index[N]` for an unreadable index line. */
  id: string;
  domain: string;
  version: string | null;
  state: "active" | "rejected";
  source: "remote" | "cached" | "snapshot";
  reason?: V2RejectionReason;
  /** Operator diagnostics; the server sends it to admins only. */
  detail?: string;
}

/**
 * The template repository's last sync (forgejo#309). A failed sync keeps the
 * last good set in use; this is what lets the page SAY it failed, and when.
 */
export interface V2TemplateStatus {
  /** `unavailable`: the index could not be read in the last sync. */
  index: "unknown" | "available" | "unavailable";
  /** When the last sync ran (UTC instant); null before the first. */
  ranAt: string | null;
  templates: V2TemplateStatusEntry[];
}

export interface TemplateStatusResult {
  templates: TemplateStatusEntry[];
  total: number;
  githubRepo: string;
  /** Absent from a server older than the v2 template engine. */
  v2?: V2TemplateStatus;
}

export interface UserTemplateItem {
  id: string;
  name: string;
  /** Which parser may use it. A lodging template is never tried on a flight. */
  domain?: WorkshopDomain;
  status: "pending" | "active" | "disabled";
  createdAt: string;
  updatedAt: string;
  stats?: { matchCount: number; successRate: number; lastUsedAt?: string };
}

/**
 * Per-purpose trip suggestion switches inside the master (spec 2026-12-01). Sent whole.
 * `requireEvidence`: a business card needs a calendar event or a plugin visit behind it.
 */
export interface TripPurposes {
  business: { enabled: boolean; requireEvidence: boolean };
  private: { enabled: boolean };
}
