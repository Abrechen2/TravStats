import { api } from "./client";
import type { StopEvidenceView } from "../stopEvidenceView";

/**
 * Legs and stops of a TravTrack day (spec 2026-11-03-travtrack-legs, §2): the
 * day as journeys and dwells, derived by the server from the privacy-safe
 * stretches, plus the owner's mode correction. Every figure that cannot be
 * derived is `null`, never 0 — the UI shows "–".
 */

export type LegMode =
  "walk" | "run" | "cycle" | "car" | "motorcycle" | "bus" | "train" | "boat" | "flight" | "unknown";

/** The modes the owner can pick; `null` hands the leg back to the automatic one. */
export const PICKABLE_MODES = [
  "walk",
  "cycle",
  "car",
  "motorcycle",
  "bus",
  "train",
  "boat",
] as const;
export type PickableMode = (typeof PICKABLE_MODES)[number];

export interface TravTrackLeg {
  /** `${fromMs}-${untilMs}` — stable for the same points. */
  id: string;
  fromMs: number;
  untilMs: number;
  mode: LegMode;
  modeSource: "auto" | "entry" | "manual";
  /** True when the server filled the mode in (car by default, train on a rail profile); additive. */
  modeInferred?: boolean;
  confidence: "high" | "low";
  entryRef: { domain: string; id: string } | null;
  distanceM: number;
  durationMs: number;
  movingMs: number | null;
  avgSpeedMps: number | null;
  maxSpeedMps: number | null;
  ascentM: number | null;
  descentM: number | null;
  /** `[west, south, east, north]`. */
  bounds: [number, number, number, number];
  /** Inclusive vertex index ranges into the day's `segments`. */
  ranges: Array<{ segment: number; from: number; to: number }>;
  /**
   * `true` on a possible drive: two stops lie apart with no fix between them, so there is no route
   * (no `ranges`), the distance is the straight line and the mode unknown. Absent on an older server.
   */
  possible?: true;
}

export interface TravTrackStop {
  fromMs: number;
  untilMs: number;
  anchor: { lat: number; lon: number };
  /** An existing stay suggestion / lodging; null when none (or suggestions are off). */
  /** `name`: what the background run already named the stop (an open question only). */
  stayRef: { id: string; status: string; name?: string } | null;
  /** Where the suggestion came from and how sure it is; absent without evidence or on an older server. */
  evidence?: StopEvidenceView;
  /**
   * The stop's name: the one the owner accepted, else a fixed place or a booked
   * lodging (`fixed`/`lodging`, spec 2026-11-05-travtrack-fixed-places), else a place visit the
   * owner holds for the stop (`visit`, e.g. an accepted suggestion); null until then.
   */
  place: {
    name: string;
    lat: number | null;
    lon: number | null;
    source: "accepted" | "fixed" | "lodging" | "visit";
    /** `FixedPlace.id` of a `fixed` place; the catalogue place of a `visit`. */
    placeId?: string;
    /** Of a `fixed` place: `home` is the owner's home ("Daheim"); absent on an older server. */
    kind?: "home" | "work" | "custom";
    lodgingStayId?: string;
    /** The place visit of a `visit` place. */
    placeVisitId?: string;
  } | null;
  /** A run of fixes folded into one stop; null (or absent on an older server) when not folded. */
  folded?: { fixCount: number } | null;
  /** Set (`true`) when the owner dismissed the stop as only a wait; absent on an older server. */
  dismissed?: true;
  /**
   * Present only when the stop spans a silence of the phone: the measured and the assumed time and
   * the silences inside it. Absent when every part is measured, and on an older server.
   */
  coverage?: TravTrackStopCoverage;
}

export interface TravTrackStopCoverage {
  observedMs: number;
  inferredMs: number;
  gaps: Array<{ fromMs: number; untilMs: number }>;
}

export interface TravTrackStopCandidate {
  name: string;
  type: string | null;
  address: string | null;
  city: string | null;
  lat: number;
  lon: number;
  distanceM: number;
}

export type LookupState = "ok" | "empty" | "degraded";

/** What a stop probably was (`GET /travtrack/stops/place`). `degraded` is a failed lookup, not "nothing there". */
export interface TravTrackStopIdentity {
  lat: number;
  lon: number;
  probable: {
    name: string;
    source: "known" | "nearbyPlace" | "address" | "photos";
    photoSupported: boolean;
  } | null;
  known: Array<{
    name: string;
    kind: "place" | "lodging";
    distanceM: number;
    lat: number;
    lon: number;
  }>;
  geocoder: LookupState;
  candidates: TravTrackStopCandidate[];
  candidatesState: LookupState;
  /** `off`: stay suggestions are switched off; only the owner's own places were asked. Absent on older servers. */
  lookup?: "on" | "off";
}

export interface AcceptedStopPlace {
  name: string;
  lat?: number | null;
  lon?: number | null;
}

/** The phone's own readings of one vertex; each is null where it gave none. */
export interface TravTrackPointDetail {
  speedMps: number | null;
  altitudeM: number | null;
  motion: string | null;
}

/** A range view's totals from the stored points, not from the simplified drawing. */
export interface TravTrackAggregates {
  distanceM: number;
  movingMs: number | null;
  maxSpeedMps: number | null;
}

export const travTrackLegsApi = {
  /** `mode: null` resets to automatic. Answers the recomputed leg. */
  setMode: async (
    span: { fromMs: number; untilMs: number },
    mode: PickableMode | null
  ): Promise<TravTrackLeg> =>
    (await api.put<TravTrackLeg>("/travtrack/legs/mode", { ...span, mode })).data,
  /** What a stop probably was; asked per visible stop. */
  stopIdentity: async (stop: TravTrackStop): Promise<TravTrackStopIdentity> =>
    (
      await api.get<TravTrackStopIdentity>("/travtrack/stops/place", {
        params: {
          lat: stop.anchor.lat,
          lon: stop.anchor.lon,
          fromMs: stop.fromMs,
          untilMs: stop.untilMs,
        },
      })
    ).data,
  /** Stores the accepted name (`null` removes it). Answers the recomputed stop. */
  setStopPlace: async (
    span: { fromMs: number; untilMs: number },
    place: AcceptedStopPlace | null
  ): Promise<TravTrackStop> =>
    (await api.put<TravTrackStop>("/travtrack/stops/place", { ...span, place })).data,
  /** Marks a stop as only a wait, or restores it. Answers the recomputed stop. */
  setStopDismissed: async (
    span: { fromMs: number; untilMs: number },
    dismissed: boolean
  ): Promise<TravTrackStop> =>
    (await api.put<TravTrackStop>("/travtrack/stops/dismissed", { ...span, dismissed })).data,
};
