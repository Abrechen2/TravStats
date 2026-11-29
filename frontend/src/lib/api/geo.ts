import { api } from "./client";

/**
 * One normalized place-search hit — mirrors the backend envelope returned by
 * `GET /api/v1/geo/search` (`backend/src/services/geo/photon.ts`'s
 * `PlaceResult`). The backend degrades to `[]` on any geocoder failure
 * (never a 5xx for a geocoder hiccup) — a non-200 response from OUR backend
 * is a real error and surfaces as a thrown `AxiosError` here.
 */
export interface PlaceSearchResult {
  /** In Latin script wherever OSM has one. */
  name: string;
  /** The name in the place's own script (on the sign) — only when it differs from `name`. */
  localName?: string;
  /** `osm:<type>/<id>` when the geocoder named one — the mirror of `PlaceResult.externalRef`. */
  externalRef?: string;
  address?: string;
  /** Part of town — tells two same-named hits in one city apart. */
  district?: string;
  city?: string;
  country?: string;
  countryCode?: string;
  lat: number;
  lon: number;
  type?: string;
}

interface Envelope<T> {
  success: boolean;
  data: T;
  /** true = the geocoder itself failed; the empty list is NOT "no matches" (#263). */
  degraded?: boolean;
}

export interface PlaceSearchResponse {
  results: PlaceSearchResult[];
  degraded: boolean;
}

/**
 * Same-origin Photon place search (search-as-you-type), proxied through our
 * backend — the browser's CSP forbids fetching Photon/Nominatim directly.
 */
export const searchPlaces = async (
  q: string,
  lang?: string,
  kind?: "ferry_terminal"
): Promise<PlaceSearchResponse> => {
  const params: Record<string, string> = { q };
  if (lang) params.lang = lang;
  if (kind) params.kind = kind;
  const { data } = await api.get<Envelope<PlaceSearchResult[]>>("/geo/search", { params });
  return { results: data.data, degraded: data.degraded === true };
};

/** Address parts resolved from a picked pin — mirrors the backend's
 * `GeocodeParts` (`GET /api/v1/geo/reverse`). `null` = nothing resolved
 * (open water is not an error). */
export interface ReverseGeocodeResult {
  name?: string | null;
  address?: string | null;
  city?: string | null;
  country?: string | null;
}

/** The nearest NAMED places around a pin (Photon reverse, limit 5) — the
 * map-pick modal's Google-Maps-like "what is here?" selection. */
export const reversePlaces = async (
  lat: number,
  lon: number,
  lang?: string,
  /** A wider look than the default 1 km (server caps: 20 hits, 5 km). */
  wider?: { limit?: number; radiusKm?: number }
): Promise<PlaceSearchResponse> => {
  const params: Record<string, string> = { lat: String(lat), lon: String(lon) };
  if (lang) params.lang = lang;
  if (wider?.limit) params.limit = String(wider.limit);
  if (wider?.radiusKm) params.radiusKm = String(wider.radiusKm);
  const { data } = await api.get<Envelope<PlaceSearchResult[]>>("/geo/reverse-places", {
    params,
  });
  return { results: data.data, degraded: data.degraded === true };
};

/**
 * The address lookup did not happen (geocoder 429/outage, `degraded: true`).
 * Thrown rather than returned as null: null means "this point has no
 * address", and the map modal must not tell a city pin it is in open water.
 */
export class ReverseGeocodeUnavailableError extends Error {
  constructor() {
    super("reverse geocoding unavailable");
    this.name = "ReverseGeocodeUnavailableError";
  }
}

/** Coordinates → address parts, proxied through our backend (same CSP
 * rationale as `searchPlaces` — the browser may not talk to Nominatim). */
export const reverseGeocode = async (
  lat: number,
  lon: number
): Promise<ReverseGeocodeResult | null> => {
  const { data } = await api.get<Envelope<ReverseGeocodeResult | null>>("/geo/reverse", {
    params: { lat: String(lat), lon: String(lon) },
  });
  if (data.degraded === true) throw new ReverseGeocodeUnavailableError();
  return data.data;
};
