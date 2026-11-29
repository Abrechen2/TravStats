/**
 * A photo journey as the web reads it — one finding of the photo scan
 * (forgejo#94, point 1: nothing on the web read `/api/v1/photo-journeys`).
 *
 * `GET /api/v1/photo-journeys` answers with Prisma rows untouched (`findMany`
 * with no `select`), so this mirrors `model PhotoJourney` with its `DateTime`
 * columns as ISO strings. Fields the row carries and this inbox never reads —
 * `userId`, `fingerprint`, `updatedAt` — are left out: a client type is a
 * contract for what the client uses, and listing a field nobody reads invites
 * somebody to read it.
 *
 * Every row is a SUGGESTION. A photograph proves where a camera was, which is
 * usually but not always where its owner was, so nothing here is travel until
 * a person answers.
 */

/** `covered`: closed because the logbook already holds it (forgejo#439), with undo. */
export type PhotoJourneyStatus = "pending" | "accepted" | "dismissed" | "covered";

/** The entry that already holds a finding — the server's shared matcher (forgejo#439). */
export interface SuggestionCoveredBy {
  kind: "visit" | "lodging" | "flight" | "stop";
  id: string;
  placeId?: string;
  lodgingId?: string;
  name: string;
  distanceM: number;
  day?: string;
}

/**
 * What the burst is taken for — one burst, one reading, ranked by how much it
 * proves (`backend/src/shared/photoScan.ts`, the rule the Companion reads too):
 *
 * - `place` — photos within 2 km of an own place with no visit that day.
 *   Carries `placeId` and `distanceKm`.
 * - `trip` — away from home near an own, already-flown airport. Carries
 *   `airportIata`, `distanceKm` and `spreadKm`.
 * - `stay` — nights away with no dated stay, named by an own place nearby.
 *   Carries `placeId` and `nights`.
 * - `visit` — a stop INSIDE a recorded trip (forgejo#211): three or more
 *   located photos over five minutes that no visit, slept-in lodging or
 *   flown airport explains. Carries `tripId`/`tripName`, what the reverse
 *   lookup called the spot (`suggestedName`, `suggestedLocalName`,
 *   `suggestedRef`) and, when an own place within reach has no visit that
 *   day, its `placeId`. The SERVER creates the place and the visit on accept.
 */
export type PhotoJourneyKind = "place" | "trip" | "stay" | "visit";

/**
 * A finding answered card by card — every kind but `visit`. A `visit` finding
 * is answered in the batch review (`components/inbox/visitReview`, forgejo#211
 * O5), so the card and its two-step accept never see one.
 */
export type CardPhotoJourney = PhotoJourney & { kind: Exclude<PhotoJourneyKind, "visit"> };

export function isCardPhotoJourney(journey: PhotoJourney): journey is CardPhotoJourney {
  return journey.kind !== "visit";
}

export interface PhotoJourney {
  id: string;
  status: PhotoJourneyStatus;
  kind: PhotoJourneyKind;
  /** The cluster's span, first photo to last. */
  startDate: string;
  endDate: string;
  /**
   * The first and last photo's calendar day where they were taken (ADR 0002
   * D4), from the server; null when the position has no zone, absent from an
   * older server. The trip an accepted finding creates spans these days.
   */
  startDay?: string | null;
  endDay?: string | null;
  /**
   * The same two instants as wall clocks where the photos were taken
   * (`YYYY-MM-DDTHH:mm:ss`): a `visit` finding is an afternoon, and the card
   * says when on the place's clock, never the reader's.
   */
  startLocal?: string | null;
  endLocal?: string | null;
  /** `visit`: the trip the stop falls in. */
  tripId?: string | null;
  tripName?: string | null;
  /** `visit`: what the lookup found at the stop; all null when nothing there had a name. */
  suggestedName?: string | null;
  /** The server's display name: the own place's, else `suggestedName`, else city/country. */
  label?: string | null;
  suggestedLocalName?: string | null;
  suggestedRef?: string | null;
  photoCount: number;
  /**
   * How many of those carried a coordinate. A cluster located by two photos
   * out of sixty deserves less trust than one located by all of them, and the
   * row says so rather than hiding it.
   */
  locatedCount: number;
  lat: number;
  lon: number;
  /** Null when the reverse lookup answered nothing — the DATES are the find. */
  countryCode: string | null;
  countryName: string | null;
  city: string | null;
  /**
   * The Immich ids behind the preview strip.
   *
   * Read for its LENGTH and nothing else: each thumbnail is addressed by its
   * INDEX through `GET /photo-journeys/:id/preview/:index/file`, because the
   * row is the grant. A client that put one of these ids in a URL would be
   * claiming a grant it does not have, and the proxy would refuse it.
   */
  previewAssetIds: string[];
  placeId: string | null;
  distanceKm: number | null;
  nights: number | null;
  airportIata: string | null;
  spreadKm: number | null;
  /**
   * `visit` findings: the nearest logged visit in the finding's trip or on its
   * days — part of the suggestion's reasoning. `withinReach` (same day, within
   * 200 m) means a visit logged since the scan already explains the stop.
   * Null for the other kinds and absent from an older server.
   */
  nearestVisit?: {
    placeId: string;
    placeName: string;
    distanceKm: number;
    sameDay: boolean;
    withinReach: boolean;
  } | null;
  createdTripId: string | null;
  createdPlaceVisitId: string | null;
  createdLodgingStayId: string | null;
  resolvedAt: string | null;
  /** How it closed without an answer: `covered` names the entry; `coverUndone` after an undo. */
  resolution?: {
    resolution?: "covered";
    coveredBy?: SuggestionCoveredBy;
    coverUndone?: unknown;
  } | null;
  createdAt: string;
}
