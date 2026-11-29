/**
 * When a location track proves ground contact, and which track countries are
 * still left to review (passport-weltbilanz, owner report 2026-11-29).
 *
 * The rule's one home; `countryEvidence.ts` re-exports it.
 *
 * forgejo#299 kept every country-day out of the evidence fold, because a
 * country-day knows neither speed nor altitude: an overflight and a week on the
 * beach read the same. TravTrack's own fixes carry both, so a richer test is
 * possible — but only a DWELL proves the ground:
 *
 * - at least `GROUND_CONTACT_MIN_MS` (60 min) of fixes that stay within
 *   `GROUND_DWELL_RADIUS_M` of where the run began;
 * - every fix in the run at ground speed (≤ `GROUND_MAX_SPEED_MPS` where the
 *   phone reported a speed) and below `GROUND_MAX_ALTITUDE_M`;
 * - a fix coarser than `GROUND_MAX_ACCURACY_M` neither starts, breaks nor ends a
 *   run — it says nothing about where the phone was;
 * - a silence longer than `GROUND_MAX_GAP_MS` ends the run: nothing was
 *   observed in between.
 *
 * An overflight has no such run — at cruise speed consecutive fixes are
 * kilometres apart, and a fix at altitude breaks any run it falls into — so it
 * stays unconfirmed. Such a contact is `transited` evidence of kind `track`
 * ("Track: Aufenthalt"): ground presence, never a visit by itself.
 */

/** One TravTrack fix, reduced to what the rule reads. */
export interface TrackFix {
  atMs: number;
  lat: number;
  lon: number;
  accuracyM: number | null;
  altitudeM: number | null;
  speedMps: number | null;
}

/** A run of fixes that stood still on the ground. */
export interface GroundDwell {
  fromMs: number;
  untilMs: number;
  /** The mean position of the run's good fixes. */
  lat: number;
  lon: number;
}

/** A dwell resolved to a country and the UTC day it began on. */
export interface GroundContact {
  code: string;
  day: string;
  minutes: number;
}

export const GROUND_CONTACT_MIN_MS = 60 * 60_000;
/** The city lookup's dwell radius (`travtrack/months/cities.ts`). */
export const GROUND_DWELL_RADIUS_M = 250;
/** About 29 km/h: a phone reporting more is moving, not dwelling. */
export const GROUND_MAX_SPEED_MPS = 8;
/** Above every inhabited place (El Alto ~4150 m), below any cruising aircraft. */
export const GROUND_MAX_ALTITUDE_M = 6000;
export const GROUND_MAX_ACCURACY_M = 1000;
export const GROUND_MAX_GAP_MS = 12 * 60 * 60_000;

const EARTH_M = 6_371_000;
const RAD = Math.PI / 180;

function metres(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

const isCoarse = (f: TrackFix): boolean =>
  !Number.isFinite(f.lat) ||
  !Number.isFinite(f.lon) ||
  (f.lat === 0 && f.lon === 0) ||
  (f.accuracyM !== null && f.accuracyM > GROUND_MAX_ACCURACY_M);

const isAirborneOrMoving = (f: TrackFix): boolean =>
  (f.speedMps !== null && f.speedMps > GROUND_MAX_SPEED_MPS) ||
  (f.altitudeM !== null && f.altitudeM > GROUND_MAX_ALTITUDE_M);

/** Every ground dwell of a track, oldest first. `fixes` must be sorted by time. */
export function groundDwells(fixes: readonly TrackFix[]): GroundDwell[] {
  const out: GroundDwell[] = [];
  let i = 0;
  while (i < fixes.length) {
    const anchor = fixes[i];
    if (isCoarse(anchor) || isAirborneOrMoving(anchor)) {
      i += 1;
      continue;
    }
    let last = i;
    let sumLat = anchor.lat;
    let sumLon = anchor.lon;
    let n = 1;
    let j = i + 1;
    for (; j < fixes.length; j++) {
      const f = fixes[j];
      if (isCoarse(f)) continue;
      if (f.atMs - fixes[last].atMs > GROUND_MAX_GAP_MS) break;
      if (isAirborneOrMoving(f) || metres(anchor, f) > GROUND_DWELL_RADIUS_M) break;
      last = j;
      sumLat += f.lat;
      sumLon += f.lon;
      n += 1;
    }
    if (fixes[last].atMs - anchor.atMs >= GROUND_CONTACT_MIN_MS) {
      out.push({
        fromMs: anchor.atMs,
        untilMs: fixes[last].atMs,
        lat: sumLat / n,
        lon: sumLon / n,
      });
      i = last + 1;
    } else {
      i += 1;
    }
  }
  return out;
}

/** The dwells of a track as country contacts; a dwell no country claims proves nothing. */
export function groundContacts(
  fixes: readonly TrackFix[],
  countryOf: (lat: number, lon: number) => string | null
): GroundContact[] {
  return groundDwells(fixes).flatMap((dwell) => {
    const code = countryOf(dwell.lat, dwell.lon);
    if (!code) return [];
    // One contact per UTC day the dwell covers: a stay across midnight attests both days.
    const minutes = Math.round((dwell.untilMs - dwell.fromMs) / 60_000);
    const days: string[] = [];
    const last = new Date(dwell.untilMs).toISOString().slice(0, 10);
    for (let t = dwell.fromMs; ; t += 86_400_000) {
      const day = new Date(t).toISOString().slice(0, 10);
      if (day > last) break;
      days.push(day);
      if (day === last) break;
    }
    return days.map((day) => ({ code: code.toUpperCase(), day, minutes }));
  });
}

/**
 * The track countries still to review: every observed country minus the ones
 * any record — a trip, a stay, a visit, a ground contact, the user's own
 * verdict — already confirms. A country confirmed once needs no review for any
 * of its days.
 */
export function trackCountriesToReview<T extends { code: string }>(
  observed: readonly T[],
  confirmed: Iterable<string>
): T[] {
  const known = new Set([...confirmed].map((c) => c.toUpperCase()));
  return observed.filter((row) => !known.has(row.code.toUpperCase()));
}
