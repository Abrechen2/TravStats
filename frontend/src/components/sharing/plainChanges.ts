import type { LinkValue } from "../../types/sharingLink";
import { formatLinkValue, linkFieldLabel } from "./linkValues";
import { distinctPair } from "./noticeValues";

type Translate = (key: string, options?: Record<string, unknown>) => string;

const NS = "sharing:plain";

/** Two places closer than this make no visible difference on a map (owner, 2026-11-29). */
export const SAME_PLACE_METERS = 100;

const EARTH_RADIUS_M = 6_371_000;

/** The latitude/longitude fact pairs that read as ONE "Lage" row, by the key stem. */
const LOCATION_STEMS: { stem: string; lat: string; lon: string }[] = [
  { stem: "base", lat: "lat", lon: "lon" },
  { stem: "lodging", lat: "lodging.lat", lon: "lodging.lon" },
  { stem: "dep", lat: "depLat", lon: "depLon" },
  { stem: "arr", lat: "arrLat", lon: "arrLon" },
  { stem: "event", lat: "eventLat", lon: "eventLon" },
  { stem: "pattern", lat: "patternLat", lon: "patternLon" },
];

/** One difference as the server reports it: a key that identifies it, the fact and both sides. */
export interface PlainInput {
  key: string;
  field: string;
  /** The reader's own value; null when there is none (a create or delete). */
  here: LinkValue | null;
  /** The other side's value. */
  there: LinkValue | null;
  /** Never hidden as insignificant: a conflict or a downgrade is a decision, however small. */
  keep?: boolean;
}

export interface PlainLocation {
  meters: number;
  /** Compass index 0..7, N first, clockwise: where the other side's point lies from yours. */
  compass: number;
  mapUrl: string;
  hereText: string;
  thereText: string;
}

export interface PlainRow {
  /** Every input key this row stands for (a "Lage" row carries two). */
  keys: string[];
  label: string;
  here: string;
  there: string;
  location: PlainLocation | null;
}

export interface PlainChanges {
  rows: PlainRow[];
  /** Differences that make no visible difference, left out of `rows`. */
  hidden: PlainInput[];
}

const numberOf = (v: LinkValue | null): number | null =>
  v && v.kind === "number" && Number.isFinite(v.value) ? v.value : null;

const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle metres and the compass sector (0 = N … 7 = NW) from `a` to `b`. */
export function locationDelta(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number }
): { meters: number; compass: number } {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  const meters = 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
  const y = Math.sin(dLon) * Math.cos(toRad(b.lat));
  const x =
    Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
    Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(dLon);
  const bearing = (Math.atan2(y, x) * 180) / Math.PI;
  return { meters, compass: Math.round(((bearing + 360) % 360) / 45) % 8 };
}

/** "35 m" below a kilometre, "1,2 km" above, in the reader's number format. */
export function formatDistance(meters: number, locale: string): string {
  if (meters < 1000) return `${Math.max(1, Math.round(meters)).toLocaleString(locale)} m`;
  const km = new Intl.NumberFormat(locale, { maximumFractionDigits: meters < 10_000 ? 1 : 0 });
  return `${km.format(meters / 1000)} km`;
}

export const COMPASS_KEYS = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;

/** The label of a fact: never the raw key, "Angabe" when nothing names it. */
export function plainFieldLabel(field: string, t: Translate): string {
  const label = linkFieldLabel(field, t);
  const missing = label === field || label.endsWith(field) || label.startsWith("sharing:");
  return missing ? t(`${NS}.unknownField`) : label;
}

const coords = (lat: number, lon: number, locale: string) => {
  const f = new Intl.NumberFormat(locale, { maximumFractionDigits: 5 });
  return `${f.format(lat)}, ${f.format(lon)}`;
};

function locationRow(
  stem: string,
  latIn: PlainInput | undefined,
  lonIn: PlainInput | undefined,
  locale: string,
  t: Translate
): { row: PlainRow; trivial: boolean } | null {
  const [latHere, latThere] = [numberOf(latIn?.here ?? null), numberOf(latIn?.there ?? null)];
  const [lonHere, lonThere] = [numberOf(lonIn?.here ?? null), numberOf(lonIn?.there ?? null)];
  // A pair whose sides are not numbers (a delete, an empty value) reads as plain values instead.
  if (latIn && (latHere === null || latThere === null)) return null;
  if (lonIn && (lonHere === null || lonThere === null)) return null;
  // A longitude alone says nothing about metres without its latitude: plain values instead.
  if (!latIn) return null;
  const from = { lat: latHere ?? 0, lon: lonHere ?? 0 };
  // Only one coordinate changed: the other stays equal, so it cancels out of the difference.
  const to = { lat: latThere ?? from.lat, lon: lonThere ?? from.lon };
  const { meters, compass } = locationDelta(from, to);
  const keys = [latIn?.key, lonIn?.key].filter((k): k is string => !!k);
  const known = latIn && lonIn;
  return {
    trivial: meters < SAME_PLACE_METERS && !(latIn?.keep || lonIn?.keep),
    row: {
      keys,
      label: t(`${NS}.location.${stem}`),
      here: known ? coords(from.lat, from.lon, locale) : "",
      there: known ? coords(to.lat, to.lon, locale) : "",
      location: {
        meters,
        compass,
        mapUrl: known
          ? `https://www.openstreetmap.org/?mlat=${to.lat}&mlon=${to.lon}#map=17/${to.lat}/${to.lon}`
          : "",
        hereText: known ? coords(from.lat, from.lon, locale) : "",
        thereText: known ? coords(to.lat, to.lon, locale) : "",
      },
    },
  };
}

/**
 * The differences of one entry as the owner reads them (2026-11-29): latitude and longitude become
 * ONE "Lage" row with a distance and direction, every fact has a human label, and a difference
 * that makes no visible difference (under 100 m, two values that read the same, empty against
 * empty) is left out and handed back in `hidden` so the card can count it.
 */
export function plainChanges(inputs: PlainInput[], locale: string, t: Translate): PlainChanges {
  const rows: PlainRow[] = [];
  const hidden: PlainInput[] = [];
  const taken = new Set<string>();
  for (const { stem, lat, lon } of LOCATION_STEMS) {
    const latIn = inputs.find((i) => i.field === lat);
    const lonIn = inputs.find((i) => i.field === lon);
    if (!latIn && !lonIn) continue;
    const made = locationRow(stem, latIn, lonIn, locale, t);
    if (!made) continue;
    for (const k of made.row.keys) taken.add(k);
    if (made.trivial) hidden.push(...inputs.filter((i) => made.row.keys.includes(i.key)));
    else rows.push(made.row);
  }
  for (const input of inputs) {
    if (taken.has(input.key)) continue;
    const [here, there] = input.here && input.there ? valuesOf(input, locale, t) : ["—", "—"];
    // A line is never judged by its caption: two "gezeichnet (184 Punkte)" can differ in shape.
    const isLine = input.here?.kind === "line" || input.there?.kind === "line";
    if (!input.keep && !isLine && input.here && input.there && sameWhenRead(input, locale, t)) {
      hidden.push(input);
      continue;
    }
    rows.push({
      keys: [input.key],
      label: plainFieldLabel(input.field, t),
      here,
      there,
      location: null,
    });
  }
  return { rows, hidden };
}

/** Rounded to the same reading (the way the card would print it), or empty against empty. */
function sameWhenRead(input: PlainInput, locale: string, t: Translate): boolean {
  const [a, b] = [input.here as LinkValue, input.there as LinkValue].map((v) =>
    formatLinkValue(v, locale, t, false)
  );
  // Only values whose caption IS the value: a list or an unreadable value reads the same while
  // differing, and must stay visible.
  const plainKinds = new Set(["time", "day", "wallClock", "text", "number", "boolean", "empty"]);
  const comparable = [input.here, input.there].every((v) => v && plainKinds.has(v.kind));
  return comparable && a === b;
}

function valuesOf(input: PlainInput, locale: string, t: Translate): [string, string] {
  const [here, there] = distinctPair(
    input.here as LinkValue,
    input.there as LinkValue,
    (v, exact) => formatLinkValue(v, locale, t, exact)
  );
  // The unrounded forms of two different numbers can still be equal as strings only when the
  // values are equal: that is the "no visible difference" case, kept as it is.
  return [here, there];
}

/** "Hans" → "Hans'" / "Norberts", "Ben's" in English: the name of the other side as an owner. */
export function possessive(name: string, language: string): string {
  if (language.startsWith("en")) return name.endsWith("s") ? `${name}'` : `${name}'s`;
  return /[sßxz]$/i.test(name) ? `${name}'` : `${name}s`;
}

/** The sentence that says where the other side's point lies. */
export function locationPhrase(
  loc: PlainLocation,
  locale: string,
  t: Translate,
  key: "locationLine" | "locationFrom" | "locationApply",
  extra: Record<string, unknown> = {}
): string {
  return t(`${NS}.${key}`, {
    distance: formatDistance(loc.meters, locale),
    direction: t(`${NS}.dir.${COMPASS_KEYS[loc.compass]}`),
    ...extra,
  });
}
