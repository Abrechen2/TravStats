import { searchPlacesDetailed, type PlaceResult } from "../../geo/photon";
import { distanceM } from "../../../shared/timeAtPlaces";
import { zoneOf } from "../../../shared/time/zoneOf";

/**
 * A fixed place by address (spec 2026-11-29-time-at-places): the typed text
 * goes through the configured geocoder (catalogue service `geocoder`) and the
 * answer says whether the user must pick. A failed geocoder is `unavailable`,
 * never "nothing found" — the two need different words in the form.
 */

/** Hits closer together than this are one building, not a choice. */
export const SAME_BUILDING_M = 150;
/** How many hits the geocoder is asked for, and how many a choice offers. */
export const GEOCODE_LIMIT = 6;

export type GeocodeCandidate = {
  address: string;
  lat: number;
  lon: number;
  zone: string | null;
  externalRef: string | null;
};

export type PlaceGeocodeAnswer = {
  status: "single" | "ambiguous" | "none" | "unavailable";
  candidates: GeocodeCandidate[];
};

/** One display line: the hit's name, its street address, its town and country, without repeats. */
export function addressLine(r: PlaceResult): string {
  const parts = [r.name, r.address, r.district, r.city, r.country]
    .map((p) => p?.trim())
    .filter((p): p is string => !!p);
  return [...new Set(parts)].join(", ");
}

function zoneSafe(lat: number, lon: number): string | null {
  try {
    return zoneOf({ lat, lon });
  } catch {
    // The zone lookup could not run: the candidate stays pickable, the save resolves it again.
    return null;
  }
}

export function classifyCandidates(results: readonly PlaceResult[]): PlaceGeocodeAnswer {
  const candidates = results.slice(0, GEOCODE_LIMIT).map((r) => ({
    address: addressLine(r),
    lat: r.lat,
    lon: r.lon,
    zone: zoneSafe(r.lat, r.lon),
    externalRef: r.externalRef ?? null,
  }));
  if (candidates.length === 0) return { status: "none", candidates };
  const first = candidates[0];
  const spread = candidates.some((c) => distanceM(first, c) > SAME_BUILDING_M);
  return spread ? { status: "ambiguous", candidates } : { status: "single", candidates: [first] };
}

export async function geocodePlaceAddress(q: string, lang?: string): Promise<PlaceGeocodeAnswer> {
  const outcome = await searchPlacesDetailed(q, {
    limit: GEOCODE_LIMIT,
    ...(lang ? { lang } : {}),
  });
  if (outcome.degraded) return { status: "unavailable", candidates: [] };
  return classifyCandidates(outcome.results);
}
