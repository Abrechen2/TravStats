import { resolveGeocoderUrls, DEFAULT_NOMINATIM_URL } from "../instanceSettingsService";
import { createHash } from "crypto";
import logger from "../../utils/logger";
import { formatStreetAddress } from "./streetAddress";
import { resolveCountryCode } from "../../shared/geo/countryCode";
import { toCoordinates } from "../../shared/geo/coordinates";
import { LruMap } from "../../utils/lruMap";

// Nominatim's usage policy demands a descriptive UA and at most 1 req/s.
// The contact URL matters (#263): a contactless UA identical across every
// self-hosted instance is the signature OSM blanket-blocks. Mirrors
// `portGeocoder.ts`.
const USER_AGENT = "TravStats/2.0 (self-hosted travel logbook; +https://travstats.de)";
const MIN_INTERVAL_MS = 1000;

/**
 * Which language the geocoder should answer in.
 *
 * Without this Nominatim replies in the LOCAL language of the place, so a
 * German logbook filled itself with 日光市, مصر and Հայաստան — text most of
 * its readers cannot read, sort, or type into a search box. Measured on a real
 * instance: 21 of 54 places and 15 of 284 properties came back in a script the
 * owner does not read.
 *
 * German first, English as the fallback for everything German has no exonym
 * for. Both are Latin script, which is the actual requirement — the point is
 * not the language, it is that the answer stays readable in the alphabet the
 * rest of the app is written in.
 *
 * Deliberately NOT the user's UI language: these strings are stored, shared by
 * every reader of the instance, and used for grouping. A field that changed
 * script depending on who last saved a row would be worse than one that is
 * consistently wrong.
 */
const GEOCODER_LANGUAGES = "de,en";
const REQUEST_TIMEOUT_MS = 5000;

export interface Coordinates {
  lat: number;
  lon: number;
  /**
   * What the provider says the hit IS in, when it said. Lets a caller refuse a
   * pin that lands in a different country than the record states (a name-only
   * "Tulip Inn" search found the one near Delhi for a hotel in Wolfenbüttel,
   * forgejo#401 / GitHub #401). Absent when the provider sent no address.
   */
  countryCode?: string;
  country?: string;
  city?: string;
}

/**
 * `failed: true` means the provider could not be asked or did not answer
 * (timeout, 429, 5xx) — NOT "there is no such place". Callers that surface a
 * reason must keep the two apart.
 */
export interface GeocodeOutcome {
  coords: Coordinates | null;
  failed: boolean;
}

export interface GeocodeParts {
  /**
   * The place's own name ("Hotel Adlon Kempinski"). Used as the search subject
   * only when there is no street address — see `buildQuery`.
   */
  name?: string | null;
  address?: string | null;
  city?: string | null;
  country?: string | null;
}

export interface ResolveCoordinatesInput extends GeocodeParts {
  lat?: number | null;
  lon?: number | null;
}

interface NominatimRow {
  lat?: unknown;
  lon?: unknown;
  display_name?: unknown;
  address?: Record<string, unknown>;
}

/** The subset of Nominatim's reverse `address` object this app fills in from. */
interface NominatimAddress {
  road?: unknown;
  house_number?: unknown;
  city?: unknown;
  town?: unknown;
  village?: unknown;
  municipality?: unknown;
  hamlet?: unknown;
  suburb?: unknown;
  district?: unknown;
  county?: unknown;
  state_district?: unknown;
  state?: unknown;
  country?: unknown;
  /** ISO 3166-1 alpha-2, lowercase — decides whether the number leads the street. */
  country_code?: unknown;
}

interface NominatimReverseRow {
  display_name?: unknown;
  address?: NominatimAddress;
}

// Geocoding results for a given normalized query are stable for the process
// lifetime, but the cache is capped (LRU, forgejo#384 MEM-7): reverse keys are
// per point at ~11 m, so a long-running instance would otherwise grow without
// end. The key
// includes the resolved base URL so switching an instance's Nominatim
// target (self-hosted vs. public) never serves a stale cross-instance
// result out of the cache.
const GEOCODE_CACHE_MAX = 5_000;
const cache = new LruMap<string, Coordinates | null>(GEOCODE_CACHE_MAX);

// Same reasoning as `cache`, for the opposite direction. Kept separate rather
// than sharing one map because the value shapes differ and a shared map would
// need a discriminator for no benefit.
const reverseCache = new LruMap<string, GeocodeParts | null>(GEOCODE_CACHE_MAX);

// Serializes every outbound request onto a single chain so concurrent saves
// cannot burst past Nominatim's 1 req/s limit — the throttle is process-wide,
// not per-call, because `queue` is reassigned to the tail of every request.
let queue: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;

/**
 * The search subject is the STREET ADDRESS when there is one, and the place's
 * NAME otherwise.
 *
 * The name used to be ignored entirely, which broke exactly the input method
 * that depends on it: a parsed booking confirmation carries "Hotel Adlon
 * Kempinski" and a city but rarely a street, so the query collapsed to
 * "Berlin" — the city centre, not the hotel — or, with no city either, to the
 * empty string, which skips the lookup altogether. That is the "Email einlesen
 * hat die Koordinaten nicht aufgelöst" report of 2026-08-05.
 *
 * The name is deliberately NOT appended when a street address exists: a
 * precise address is the better search subject, and a generic name
 * ("Ferienwohnung", "Zuhause") would only add noise to a query that already
 * works.
 */
function buildQuery(parts: GeocodeParts): string {
  const address = parts.address?.trim();
  const subject = address || parts.name?.trim();
  return [subject, parts.city, parts.country]
    .map((p) => p?.trim())
    .filter((p): p is string => !!p)
    .join(", ");
}

/**
 * Statuses that mean "ask again later" rather than "there is no such place".
 * Everything else non-OK is a definitive answer about the query and may be
 * cached — a malformed query would otherwise be retried on every call.
 */
/** A 408/429/5xx answer: says nothing about the point; `retryAfterMs` from its `Retry-After`. */
class TransientGeocoderError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs: number | null
  ) {
    super(`reverse geocoding provider returned ${status}`);
  }
}

/** `Retry-After` as milliseconds: seconds or an HTTP date; null when absent or unreadable. */
export function retryAfterMs(header: string | null, nowMs = Date.now()): number | null {
  if (!header) return null;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - nowMs) : null;
}

function isTransientStatus(status: number): boolean {
  return status >= 500 || status === 429 || status === 408;
}

/** The configured Nominatim base URL (DB > ENV > public default), no trailing slash. */
export async function resolveNominatimBase(): Promise<string> {
  let nominatimUrl = DEFAULT_NOMINATIM_URL;
  try {
    const settings = await resolveGeocoderUrls();
    nominatimUrl = settings.nominatimUrl;
  } catch (error) {
    nominatimUrl = DEFAULT_NOMINATIM_URL;
    logger.warn({ error }, "failed to resolve geocoder settings, falling back to the default URL");
  }
  return nominatimUrl.replace(/\/+$/, "");
}

/** A non-OK answer from the search endpoint; the caller maps the status to its own vocabulary. */
export class GeocoderHttpError extends Error {
  constructor(readonly status: number) {
    super(`geocoding provider returned ${status}`);
  }
}

const PLACE_SEARCH_TIMEOUT_MS = 8000;

/**
 * Free-text place search (the port picker's fallback) through the SAME queue,
 * throttle and configured base URL as every other Nominatim call, so the
 * instance as a whole stays inside 1 req/s (forgejo#359). Returns the raw
 * decoded JSON; throws `GeocoderHttpError` on a non-OK status and whatever
 * fetch throws on a network failure or timeout.
 */
export async function searchPlaces(query: string, limit: number): Promise<unknown> {
  const baseUrl = await resolveNominatimBase();
  const task = queue.then(async () => {
    await throttle();
    const url = `${baseUrl}/search?q=${encodeURIComponent(query)}&format=json&addressdetails=1&limit=${limit}`;
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, "Accept-Language": GEOCODER_LANGUAGES },
      signal: AbortSignal.timeout(PLACE_SEARCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new GeocoderHttpError(res.status);
    return (await res.json()) as unknown;
  });
  queue = task.catch(() => undefined);
  return task;
}

/** Test seam: forget the throttle clock. */
export function resetNominatimThrottleForTests(): void {
  lastRequestAt = 0;
}

async function throttle(): Promise<void> {
  const wait = Math.max(0, MIN_INTERVAL_MS - (Date.now() - lastRequestAt));
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestAt = Date.now();
}

function parseRow(row: NominatimRow): Coordinates | null {
  // `Number(null)` and `Number("")` are both 0, and 0/0 is a real point in the
  // Atlantic — so a row with a missing latitude used to parse as a finite,
  // in-range, entirely wrong position (AUD-071). `toCoordinates` refuses the
  // coercion and the bounds in one place.
  const base = toCoordinates(row.lat, row.lon);
  if (base === null) return null;
  const a = row.address;
  if (!a || typeof a !== "object") return base;
  const code = str(a.country_code);
  const country = str(a.country);
  const city = str(a.city) ?? str(a.town) ?? str(a.village) ?? str(a.municipality);
  return {
    ...base,
    ...(code ? { countryCode: code.toUpperCase() } : {}),
    ...(country ? { country } : {}),
    ...(city ? { city } : {}),
  };
}

/** How many rows the locality retry reads to find one that names the place. */
const RETRY_LIMIT = 5;
/** A locality word shorter than this ("C", "am") proves nothing about a hit. */
const MIN_LOCALITY_WORD = 3;

function normalizeForMatch(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/**
 * The retry for a locality OSM spells differently: street (first segment) +
 * country (last segment), with the dropped middle kept as the words a hit must
 * name. `null` when the query has no middle to drop or the middle carries no
 * word to check a hit against (a bare postcode) — a retry that cannot be
 * verified is not attempted.
 *
 * Why the check: bookings name places by their marketing name ("Arlanda" for
 * the settlement OSM calls "Arlandastad"), which is what the retry rescues. But
 * without the town, "Hauptstraße 5, Deutschland" matches any Hauptstraße in the
 * country, and a pin in the wrong town is worse than no pin.
 */
function localityRetry(query: string): { query: string; localityWords: string[] } | null {
  const segments = query
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length < 3) return null;
  const localityWords = segments
    .slice(1, -1)
    .flatMap((segment) => normalizeForMatch(segment).split(/[^\p{L}]+/u))
    .filter((word) => word.length >= MIN_LOCALITY_WORD);
  if (localityWords.length === 0) return null;
  return { query: `${segments[0]}, ${segments[segments.length - 1]}`, localityWords };
}

/**
 * What a log line may say about a geocoder query: a short hash (to tell repeats
 * apart) and its length — never the text. A query is somebody's address, hotel
 * or calendar location, and debug logs travel into support bundles (rc.45).
 */
export function queryLogRef(query: string): { queryHash: string; queryLength: number } {
  return {
    queryHash: createHash("sha256").update(query).digest("hex").slice(0, 12),
    queryLength: query.length,
  };
}

async function fetchVerifiedCoordinates(
  retry: { query: string; localityWords: string[] },
  baseUrl: string,
  quiet = false
): Promise<Coordinates | null> {
  const url = `${baseUrl}/search?q=${encodeURIComponent(retry.query)}&format=json&addressdetails=1&limit=${RETRY_LIMIT}`;
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    logger.warn({ status: res.status }, "geocoding locality retry non-OK");
    if (isTransientStatus(res.status)) {
      throw new Error(`geocoding provider returned ${res.status}`);
    }
    return null;
  }
  const rows = (await res.json()) as NominatimRow[];
  if (!Array.isArray(rows)) return null;
  const match = rows.find((row) => {
    const name = typeof row.display_name === "string" ? normalizeForMatch(row.display_name) : "";
    return retry.localityWords.some((word) => name.includes(word));
  });
  if (!match) {
    logger.warn("geocoding locality retry found no hit in the named locality");
    if (!quiet)
      logger.debug(
        queryLogRef(retry.query),
        "geocoding locality retry found no hit in the named locality"
      );
    return null;
  }
  return parseRow(match);
}

async function fetchCoordinates(
  query: string,
  baseUrl: string,
  quiet = false
): Promise<Coordinates | null> {
  // No query text ever reaches the logs: a hash and a length at most, and nothing at all for
  // a private query (a calendar location).
  const q = quiet ? {} : queryLogRef(query);
  const url = `${baseUrl}/search?q=${encodeURIComponent(query)}&format=json&addressdetails=1&limit=1`;
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    logger.warn({ status: res.status }, "geocoding lookup non-OK");
    logger.debug({ ...q, status: res.status }, "geocoding lookup non-OK");
    // A 5xx, a 429 or a timeout says nothing about the place — it says the
    // provider is having a moment. Returning null here made the caller cache
    // it as a confirmed miss for the life of the process, so one bad minute
    // permanently unresolved every address asked for during it (AUD-064).
    // Thrown, so it takes the existing transient path, which does not cache.
    if (isTransientStatus(res.status)) {
      throw new Error(`geocoding provider returned ${res.status}`);
    }
    return null;
  }
  const rows = (await res.json()) as NominatimRow[];
  if (!Array.isArray(rows) || rows.length === 0) {
    logger.warn("geocoding found no results");
    logger.debug(q, "geocoding found no results");
    return null;
  }
  const coords = parseRow(rows[0]);
  if (coords === null) {
    logger.warn("geocoding response had unparseable coordinates");
    // The answer row names the place too: only its field names.
    logger.debug(
      { ...q, rowFields: Object.keys(rows[0] ?? {}) },
      "geocoding response had unparseable coordinates"
    );
  }
  return coords;
}

/**
 * Resolve free-text address parts to coordinates via OSM Nominatim.
 * Never throws — every failure path (network error, non-OK, no result,
 * unparseable coordinates) logs a warning and resolves to `null` so a
 * lodging save is never blocked by a flaky or rate-limiting geocoder.
 */
export async function geocodeAddress(parts: GeocodeParts): Promise<Coordinates | null> {
  return (await geocodeAddressDetailed(parts)).coords;
}

/**
 * `geocodeAddress` that also says whether a null was a provider failure.
 * `privateQuery`: the text is personal (a calendar location) — it is neither kept in this
 * module's cache nor written to any log; the caller keeps its own hashed cache.
 */
export async function geocodeAddressDetailed(
  parts: GeocodeParts,
  options: { privateQuery?: boolean } = {}
): Promise<GeocodeOutcome> {
  const query = buildQuery(parts);
  if (!query) return { coords: null, failed: false };
  const quiet = options.privateQuery === true;

  const baseUrl = await resolveNominatimBase();
  const key = `${baseUrl}|${query.toLowerCase()}`;
  const cached = quiet ? undefined : cache.get(key);
  if (cached !== undefined) return { coords: cached, failed: false };

  // Chain onto the shared queue so this call's request (and its throttle
  // wait) is serialized after every other in-flight/queued geocode call.
  const task = queue.then(async () => {
    await throttle();
    try {
      let coords = await fetchCoordinates(query, baseUrl, quiet);
      const retry = coords === null ? localityRetry(query) : null;
      if (retry) {
        await throttle();
        coords = await fetchVerifiedCoordinates(retry, baseUrl, quiet);
      }
      // Only cache a definitive answer (found or confirmed-empty/unparseable).
      // A thrown error is transient (network blip, timeout) and must not
      // poison the cache for the process lifetime.
      if (!quiet) cache.set(key, coords);
      return { coords, failed: false };
    } catch (error) {
      logger.warn({ error }, "geocoding failed");
      if (!quiet) logger.debug(queryLogRef(query), "geocoding failed");
      return { coords: null, failed: true };
    }
  });
  queue = task.catch(() => undefined);
  return task;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

async function fetchAddress(
  lat: number,
  lon: number,
  baseUrl: string
): Promise<GeocodeParts | null> {
  const url =
    `${baseUrl}/reverse?lat=${encodeURIComponent(String(lat))}` +
    `&lon=${encodeURIComponent(String(lon))}&format=json&zoom=18&addressdetails=1` +
    `&accept-language=${encodeURIComponent(GEOCODER_LANGUAGES)}`;
  const res = await fetch(url, {
    // Nominatim reads the language from the header as well, and honours
    // whichever it sees — sending both is what makes a self-hosted instance
    // behave like the public one.
    headers: { "User-Agent": USER_AGENT, "Accept-Language": GEOCODER_LANGUAGES },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    logger.warn({ status: res.status }, "reverse geocoding non-OK");
    logger.debug({ lat, lon, status: res.status }, "reverse geocoding non-OK");
    // Same rule as `fetchCoordinates`: a 429/5xx/timeout says nothing about
    // the point. Returning null here cached "no address" for the process
    // lifetime and told the map modal the pin was in open water.
    if (isTransientStatus(res.status)) {
      throw new TransientGeocoderError(res.status, retryAfterMs(res.headers.get("retry-after")));
    }
    return null;
  }
  const row = (await res.json()) as NominatimReverseRow;
  const a = row?.address;
  if (!a) {
    logger.warn("reverse geocoding returned no address block");
    logger.debug({ lat, lon }, "reverse geocoding returned no address block");
    return null;
  }
  // Nominatim names the settlement differently by place type, so all four
  // spellings have to be consulted — a hotel in a village returns `village`
  // and no `city`, and dropping that would leave the field empty for exactly
  // the addresses hardest to type by hand.
  //
  // Below the settlement, fall back to the next-larger unit. A pin in a
  // national park or a bay is in no settlement at all: measured on the
  // owner's account, Nominatim answered `suburb` + `state` for the Greater
  // Blue Mountains, `county` + `state` for Redwood, and only `district` for
  // Ha Long Bay — five landmarks read "—" in the place column while every
  // one of them has a place it belongs to. Owner's ruling: show the district
  // or the state rather than nothing.
  const city =
    str(a.city) ??
    str(a.town) ??
    str(a.village) ??
    str(a.municipality) ??
    str(a.hamlet) ??
    str(a.suburb) ??
    str(a.district) ??
    str(a.county) ??
    str(a.state_district) ??
    str(a.state);
  const road = str(a.road);
  const houseNumber = str(a.house_number);
  // Order by country, not by our own habit: "50 Southwest Morrison Street", not
  // "Southwest Morrison Street 50". See services/geo/streetAddress.ts.
  const address = formatStreetAddress(road, houseNumber, str(a.country_code)) ?? null;
  const parts: GeocodeParts = { address, city, country: str(a.country) };
  // All three empty is indistinguishable from "no answer" to every caller, so
  // report it as one rather than handing back a hollow object.
  if (!parts.address && !parts.city && !parts.country) return null;
  return parts;
}

/**
 * The opposite direction: coordinates -> address parts.
 *
 * Needed because a pin dropped on the map or a pasted coordinate pair is a
 * perfectly good way to enter a lodging, and used to leave address/city/country
 * empty forever — the location was found but never COMPLETED. Shares the same
 * process-wide queue, throttle and never-throws contract as `geocodeAddress`,
 * because it hits the same 1 req/s Nominatim budget.
 */
export async function reverseGeocode(lat: number, lon: number): Promise<GeocodeParts | null> {
  return (await reverseGeocodeDetailed(lat, lon)).parts;
}

/** `reverseGeocode` plus whether the provider failed (`degraded`) - for the map modal. */
export interface ReverseGeocodeOutcome {
  parts: GeocodeParts | null;
  /** With `degraded`: how long the provider asked to be left alone (`Retry-After`), when it said. */
  retryAfterMs?: number;
  /**
   * true = the lookup did not happen (429, 5xx, timeout, network). `parts`
   * is then null for that reason, NOT because the point has no address -
   * the modal says "could not be looked up" instead of implying open water.
   */
  degraded: boolean;
}

export async function reverseGeocodeDetailed(
  lat: number,
  lon: number
): Promise<ReverseGeocodeOutcome> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { parts: null, degraded: false };
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return { parts: null, degraded: false };

  const baseUrl = await resolveNominatimBase();
  // Rounded to ~11 m: a pin nudged by a few metres is the same address, and
  // without rounding the cache would miss on every drag.
  const key = `${baseUrl}|${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cached = reverseCache.get(key);
  if (cached !== undefined) return { parts: cached, degraded: false };

  const task = queue.then(async (): Promise<ReverseGeocodeOutcome> => {
    await throttle();
    try {
      const parts = await fetchAddress(lat, lon, baseUrl);
      reverseCache.set(key, parts);
      return { parts, degraded: false };
    } catch (error) {
      // Transient (timeout, network blip) — deliberately NOT cached, so the
      // next save retries instead of being told "no address" for the process
      // lifetime.
      logger.warn({ error }, "reverse geocoding failed");
      logger.debug({ lat, lon }, "reverse geocoding failed");
      const wait = error instanceof TransientGeocoderError ? error.retryAfterMs : null;
      return wait === null
        ? { parts: null, degraded: true }
        : { parts: null, degraded: true, retryAfterMs: wait };
    }
  });
  queue = task.catch(() => undefined);
  return task;
}

/**
 * Fill ONLY the address fields the caller left empty, from the coordinates.
 *
 * Never overwrites something the user typed — a hand-entered "Hotel Adlon,
 * Berlin" must survive even when Nominatim would phrase it differently. Returns
 * `null` when there is nothing to add, so callers can skip the write entirely.
 */
export async function completeAddressFromCoordinates(
  input: ResolveCoordinatesInput
): Promise<GeocodeParts | null> {
  const { lat, lon } = input;
  if (lat == null || lon == null) return null;
  // A country field that names no country counts as missing. It is not empty —
  // an Armani confirmation prints "Burj Khalifa, Downtown Dubai" and never the
  // word "Emirates", so the field held "Dubai": a city, standing in the country
  // filter as its own country, with no flag and one country too many in every
  // count. The pin knew better all along.
  const countryIsNotACountry =
    Boolean(input.country?.trim()) && resolveCountryCode(input.country) === null;
  const missing =
    !input.address?.trim() || !input.city?.trim() || !input.country?.trim() || countryIsNotACountry;
  if (!missing) return null;

  const resolved = await reverseGeocode(lat, lon);
  if (resolved === null) return null;

  const filled: GeocodeParts = {};
  if (!input.address?.trim() && resolved.address) filled.address = resolved.address;
  if (!input.city?.trim() && resolved.city) filled.city = resolved.city;
  if ((!input.country?.trim() || countryIsNotACountry) && resolved.country)
    filled.country = resolved.country;
  return Object.keys(filled).length > 0 ? filled : null;
}

/**
 * Route-facing helper: returns `null` to mean "leave coordinates untouched"
 * — either because the caller already supplied explicit coordinates (their
 * own pin always wins, never overwritten by a geocode), or because there is
 * no address material to geocode. Otherwise delegates to `geocodeAddress`.
 */
export async function resolveCoordinates(
  input: ResolveCoordinatesInput
): Promise<Coordinates | null> {
  if (input.lat != null && input.lon != null) return null;
  return geocodeAddress(input);
}
