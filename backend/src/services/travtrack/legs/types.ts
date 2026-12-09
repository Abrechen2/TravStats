import type { StopEvidenceView } from "./stopEvidence";
/**
 * The leg model of a TravTrack day (spec 2026-11-03-travtrack-legs, §1/§2).
 * The wire shapes are the contract the Companion built against: change them
 * only through the spec.
 */

export const LEG_MODES = [
  "walk",
  "run",
  "cycle",
  "car",
  "motorcycle",
  "bus",
  "train",
  "boat",
  "flight",
  "unknown",
] as const;
export type LegMode = (typeof LEG_MODES)[number];

export type LegModeSource = "auto" | "entry" | "manual";

export type Leg = {
  /** `${fromMs}-${untilMs}`: stable for the same points. */
  id: string;
  fromMs: number;
  untilMs: number;
  mode: LegMode;
  modeSource: LegModeSource;
  /**
   * True when no answer, entry or reading named the mode and the server filled it in (car, or
   * train on a rail-speed profile; `inferMode.ts`). Never true with `modeSource` `manual`/`entry`.
   */
  modeInferred: boolean;
  /** `auto` only can be `low`; entry and manual are `high`. */
  confidence: "high" | "low";
  entryRef: { domain: string; id: string } | null;
  distanceM: number;
  durationMs: number;
  movingMs: number | null;
  avgSpeedMps: number | null;
  maxSpeedMps: number | null;
  ascentM: number | null;
  descentM: number | null;
  /** `[west, south, east, north]` */
  bounds: [number, number, number, number];
  /** Vertex index ranges into the day's `segments`, inclusive. */
  ranges: Array<{ segment: number; from: number; to: number }>;
  /**
   * Present (`true`) on a "possible drive" (`possibleDrives.ts`): the phone left no fix between two
   * stops that lie apart, so no route is known. It holds no ranges, `distanceM` is the straight line
   * between the stops, and the mode is `unknown`. Absent otherwise (additive).
   */
  possible?: true;
};

export type Stop = {
  fromMs: number;
  untilMs: number;
  anchor: { lat: number; lon: number };
  /**
   * `name`: what the background run already named the stop (a pending finding's name), so the
   * day view reads it instead of looking the stop up on open.
   */
  stayRef: { id: string; status: string; name?: string } | null;
  /** Where the suggestion came from and how sure it is; absent when the stay holds no evidence (additive). */
  evidence?: StopEvidenceView;
  /** The name the owner accepted for this stop (spec "As built — stop places"); null until then. */
  place: StopPlace | null;
  /** Set when the stop is a run of fixes folded into a fixed place or a lodging; null otherwise. */
  folded: { fixCount: number } | null;
  /**
   * Present (`true`) when the owner marked the stop as only a wait
   * (`PUT /travtrack/stops/dismissed`). Absent otherwise, so a client that
   * never heard of it reads every stop as before.
   */
  dismissed?: true;
  /**
   * `true` when the stay began before the day it is shown on (`fromMs` is then the day's start),
   * or ends after it (`untilMs` is the day's end). Absent otherwise. Additive: a client that
   * never heard of it draws the clipped span.
   */
  openStart?: true;
  openEnd?: true;
  /**
   * Present only when the stop spans a silence of the phone (a stay joined across a recording gap):
   * how much of it was measured and how much is assumed. Absent when every part is measured, so a
   * client that never heard of it reads the stop as before.
   */
  coverage?: StopCoverage;
};

export type StopCoverage = {
  /** Time covered by fixes; `observedMs + inferredMs` is the stop's duration. */
  observedMs: number;
  /** Time the stop covers across a silence: assumed, never measured. */
  inferredMs: number;
  /** The silences inside the stop, clipped to it. */
  gaps: Array<{ fromMs: number; untilMs: number }>;
};

export type StopPlace = {
  name: string;
  /** Where the named place lies; null when the owner named it without a position. */
  lat: number | null;
  lon: number | null;
  /** `visit`: a place visit the owner holds for this stop (`visitPlaces.ts`); additive. */
  source: "accepted" | "fixed" | "lodging" | "visit";
  /** `FixedPlace.id` of a `fixed` place; the catalogue `Place.id` of a `visit`. */
  placeId?: string;
  /** Of a `fixed` place: `home` is the owner's home, which the day view shows as "Daheim" (additive). */
  kind?: "home" | "work" | "custom";
  /** The `PlaceVisit` of a `visit` place. */
  placeVisitId?: string;
  /** The `LodgingStay` of a `lodging` place. */
  lodgingStayId?: string;
};

/** A stored acceptance, bound to a span of time. */
export type StopPlaceRow = {
  fromMs: number;
  untilMs: number;
  name: string;
  lat: number | null;
  lon: number | null;
  updatedAtMs: number;
};

/** A place visit of the account, with its place's position. */
export type StopVisitRow = {
  id: string;
  placeId: string;
  name: string;
  lat: number;
  lon: number;
  /** `visited_at_utc`; null when the visit is known only to the day (or not dated). */
  atMs: number | null;
  /** Made by the owner's explicit accept in the day view: that name outranks a fixed place or lodging. */
  fromAccept?: boolean;
};

/** A stored mode correction, bound to a span of time. */
export type LegOverride = {
  fromMs: number;
  untilMs: number;
  mode: LegMode;
  updatedAtMs: number;
};

/** A stay suggestion a stop may point at. */
export type StayCandidate = {
  id: string;
  status: string;
  fromMs: number;
  untilMs: number;
  /** The stay finding's evidence JSON; read only by `stopEvidenceView`. */
  evidence?: unknown;
  /** The place visit accepting the stay wrote; names the stop (`visitPlaces.ts`). */
  visitId?: string | null;
  /** The finding's name; null when it names none. */
  name?: string | null;
};
