import { distanceM } from "../classify";
import type { SafeSpan } from "../readSafe";
import { nearPrivacyZone } from "./derive";
import type { StayCandidate, Stop, StopVisitRow } from "./types";

/**
 * A stop the owner already holds a place visit for is that place (prod, 01.12.2026: two
 * suggestions accepted in the inbox — "McDonald's Merklingen", "Kloster Maulbronn" — and the
 * day view still asked to pick a place for both stops). `place_visits` is the one record: the
 * stop reads it on every derivation and nothing is copied into `travtrack_stop_places`.
 * Display only: no visit is ever made from a stop here ("track never a visit").
 */

/** A visit stored to the minute may lie up to this far before the first fix of its stop. */
export const VISIT_TIME_SLACK_MS = 60_000;
/** How far from the stop a time-matched visit's place may lie. */
export const VISIT_REACH_M = 500;

/** The visit a stop holds: the one its accepted stay wrote, else one dated inside it nearby. */
function visitFor(
  stop: Stop,
  visits: readonly StopVisitRow[],
  stays: readonly StayCandidate[]
): StopVisitRow | null {
  const dist = (v: StopVisitRow) => distanceM(stop.anchor, { lat: v.lat, lon: v.lon });
  // A stay is matched to a stop by time alone; its visit must also lie where the stop is.
  const stay = stop.stayRef ? stays.find((s) => s.id === stop.stayRef!.id) : undefined;
  const linked =
    stay?.status === "accepted" && stay.visitId
      ? visits.find((v) => v.id === stay.visitId && dist(v) <= VISIT_REACH_M)
      : undefined;
  if (linked) return linked;
  return visits
    .filter(
      (v) =>
        v.atMs !== null &&
        v.atMs >= stop.fromMs - VISIT_TIME_SLACK_MS &&
        v.atMs <= stop.untilMs &&
        dist(v) <= VISIT_REACH_M
    )
    .reduce<StopVisitRow | null>((b, v) => (b === null || dist(v) < dist(b) ? v : b), null);
}

/**
 * Names every still unnamed stop from the visit it holds. A stop already named (accepted,
 * fixed place, lodging) keeps its name, and a visit in or beside a privacy zone is not shown,
 * as with any other name (`stopOf`).
 */
export function nameStopsFromVisits(
  stops: readonly Stop[],
  visits: readonly StopVisitRow[],
  stays: readonly StayCandidate[],
  circles: SafeSpan["circles"]
): Stop[] {
  if (visits.length === 0) return [...stops];
  return stops.map((stop) => {
    const named = stop.place;
    if (named !== null && named.source !== "fixed" && named.source !== "lodging") return stop;
    const visit = visitFor(stop, visits, stays);
    // A fixed place or lodging keeps its name unless the owner accepted another one for the stop.
    if (named !== null && !visit?.fromAccept) return stop;
    if (!visit || nearPrivacyZone(stop.anchor, circles) || nearPrivacyZone(visit, circles))
      return stop;
    return {
      ...stop,
      place: {
        name: visit.name,
        lat: visit.lat,
        lon: visit.lon,
        source: "visit",
        placeId: visit.placeId,
        placeVisitId: visit.id,
      },
    };
  });
}
