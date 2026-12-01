import { reversePlaces } from "../../../lib/api/geo";
import { travplanApi, type PlanPlace } from "../../../lib/api/travplan";
import { logger } from "../../../lib/logger";

/** A marker dropped at country zoom lands kilometres off: look as far as the geocoder allows. */
const LOOK_AROUND = { limit: 20, radiusKm: 5 };
const SETTLEMENTS = new Set(["city", "town", "village", "hamlet", "locality", "suburb"]);

/** A search hit this close to the tapped place is the same place, and lends it its time zone. */
const SAME_PLACE_KM = 10;

const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const r = Math.PI / 180,
    dLat = (b.lat - a.lat) * r,
    dLon = (b.lon - a.lon) * r,
    h =
      Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

/**
 * The named places around a point on the map, through the instance's own geocoder. `degraded`
 * means the lookup did not happen (geocoder off, limited or down), which is not "nothing here".
 */
export async function nearbyPlaces(
  lat: number,
  lon: number,
  language: "de" | "en"
): Promise<{ places: PlanPlace[]; degraded: boolean }> {
  const { results, degraded } = await reversePlaces(lat, lon, language, LOOK_AROUND);
  const toPlace = (r: (typeof results)[number], name: string): PlanPlace => ({
    name,
    lat: r.lat,
    lon: r.lon,
    country: r.countryCode ? r.countryCode.toUpperCase() : null,
    zone: null,
    ref: r.externalRef && name === r.name ? { kind: "geo", id: r.externalRef } : null,
  });
  // One sleeps in a town, not in a church: a hit stands for its settlement, once each. Only when
  // no hit names one (open country) are the hits themselves offered.
  const towns = new Map<string, PlanPlace>();
  for (const r of results) {
    const name = r.type && SETTLEMENTS.has(r.type) ? r.name : r.city;
    if (name && !towns.has(name)) towns.set(name, toPlace(r, name));
  }
  return {
    degraded,
    places: towns.size ? [...towns.values()] : results.map((r) => toPlace(r, r.name)),
  };
}

/**
 * The plan's own place search knows time zones; the reverse lookup does not. The nearest hit of
 * that search under the same name lends the zone. A failing search keeps the place without one,
 * which the plan accepts.
 */
export async function resolvePlace(place: PlanPlace, language: "de" | "en"): Promise<PlanPlace> {
  try {
    const { places } = await travplanApi.places(place.name, language);
    const near = places
      .map((h) => h.place)
      .filter((p) => p.zone && km(p, place) <= SAME_PLACE_KM)
      .sort((a, b) => km(a, place) - km(b, place))[0];
    return near ? { ...place, zone: near.zone, country: place.country ?? near.country } : place;
  } catch (cause) {
    logger.warn("Place search for a time zone failed", cause);
    return place;
  }
}

/**
 * The place a booking names, through the plan's own place search: its first hit, or null when the
 * search knows none. A failing search throws, so the caller can say it failed rather than "unknown".
 */
export async function namedPlace(name: string, language: "de" | "en"): Promise<PlanPlace | null> {
  if (!name.trim()) return null;
  const { places } = await travplanApi.places(name.trim(), language);
  return places[0]?.place ?? null;
}
