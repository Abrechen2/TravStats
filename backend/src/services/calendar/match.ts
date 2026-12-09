/**
 * Does a calendar event belong to a TravTrack stop? (spec
 * 2026-11-23-plugins-and-calendar.md, "Matching events to stops"). Pure: the
 * caller brings the geocoded location and the places beside the stop.
 *
 *  1. Time: the spans overlap by at least half of the shorter one, or the stop
 *     starts within an hour of the event (a visit overruns its slot). An
 *     all-day event matches only together with a place.
 *  2. Place, one of: the location geocodes to within 300 m of the stop; the
 *     location text names an own place beside the stop or the venue already
 *     found; a keyword rule names an own place beside the stop.
 *     Same local day (owner, 2026-12-08: an event's date is reliable, its time is not): an event
 *     on the stop's day whose location or title NAMES the venue or an own place beside the stop,
 *     or whose location is the stop's street address, matches whatever the clock says. Never
 *     geocoded, never a rule's place, never context only — the clock was the only thing missing.
 *  3. Without a place the event is context only: it may lend a purpose, never
 *     a place — the evidence says which of these it was.
 */
import { haversineKm } from "../../shared/geo/haversine";
import { localDay } from "../../shared/time/instant";
import type { CalendarEvent } from "./icsParse";

export const PLACE_MATCH_M = 300;
export const START_NEAR_MS = 60 * 60_000;
export const MIN_OVERLAP_SHARE = 0.5;

export type TimeMatch = "overlap" | "startNear" | "sameDay";
export type PlaceMatch = "geocoded" | "placeName" | "rulePlace";
export type MatchKind = PlaceMatch | "context";

export interface StopSpan {
  fromMs: number;
  untilMs: number;
  lat: number;
  lon: number;
  /** The stop's local zone; without it no same-day match can be made. */
  zone?: string;
}

export interface Located {
  lat: number;
  lon: number;
}

export interface NamedPlace extends Located {
  id: string | null;
  name: string;
}

export const metersBetween = (a: Located, b: Located): number =>
  Math.round(haversineKm(a, b) * 1000);

/** How the event's time relates to the stop, or null when it does not. */
export function timeMatch(event: CalendarEvent, stop: StopSpan): TimeMatch | null {
  const overlap = Math.min(event.endMs, stop.untilMs) - Math.max(event.startMs, stop.fromMs);
  const shorter = Math.min(event.endMs - event.startMs, stop.untilMs - stop.fromMs);
  if (event.allDay) return overlap > 0 ? "overlap" : null;
  if (shorter > 0 && overlap >= shorter * MIN_OVERLAP_SHARE) return "overlap";
  if (Math.abs(stop.fromMs - event.startMs) <= START_NEAR_MS) return "startNear";
  return null;
}

const DAY_MS = 86_400_000;
const dayAfter = (day: string): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

/** Whether the event falls on the stop's local day, by date only — the clock is ignored. */
export function sameLocalDay(event: CalendarEvent, stop: StopSpan): boolean {
  if (!stop.zone) return false;
  const day = localDay(new Date(stop.fromMs), stop.zone);
  if (event.allDay && event.startDay)
    return event.startDay <= day && day < (event.endDay ?? dayAfter(event.startDay));
  return localDay(new Date(event.startMs), stop.zone) === day;
}

/** Lower case, accents and punctuation gone, words single-spaced. */
export function normaliseText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Whether a location text names a place: one contains the other as whole
 * words, or every word of the place's name (ignoring words under three letters)
 * appears in the location.
 */
export function textNames(location: string, name: string): boolean {
  const loc = ` ${normaliseText(location)} `;
  const n = normaliseText(name);
  if (!n || loc.trim() === "") return false;
  if (loc.includes(` ${n} `)) return true;
  if (` ${n} `.includes(loc)) return loc.trim().length >= 3;
  const words = n.split(" ").filter((w) => w.length >= 3);
  return words.length > 0 && words.every((w) => loc.includes(` ${w} `));
}

/**
 * Whether a location text is the stop's street address, without a geocoder: every word and number
 * of the street line appears in the location ("Bahnhofstr. 5" is "Bahnhofstraße 5"), and the
 * stop's town too when the lookup named one.
 */
export function addressNames(
  location: string,
  address: { address: string | null; city: string | null } | null
): boolean {
  if (!address?.address) return false;
  const spell = (t: string) => normaliseText(t).replace(/(\p{L})str\b/gu, "$1strasse");
  const loc = ` ${spell(location).replace(/\bstr\b/g, "strasse")} `;
  const tokens = spell(address.address)
    .replace(/\bstr\b/g, "strasse")
    .split(" ")
    .filter(Boolean);
  if (!tokens.some((t) => t.length >= 4) || !tokens.every((t) => loc.includes(` ${t} `)))
    return false;
  // The same street and number exist in every town: the stop's town must be named too.
  const city = address.city ? spell(address.city) : "";
  return city !== "" ? loc.includes(` ${city} `) : tokens.some((t) => /\d/.test(t));
}

/** A venue's own name, and its head before a comma ("Santo, Holzkirchen" is also "Santo"). */
function nameVariants(name: string): string[] {
  const head = name.split(",")[0]?.trim() ?? "";
  return head.length >= 4 && head !== name.trim() ? [name, head] : [name];
}

export interface PlaceEvidence {
  /** The geocoded location, or null when it was not asked or found nothing. */
  geocoded: Located | null;
  /** Own places beside the stop, and the venue V2 found (id null). */
  named: readonly NamedPlace[];
  /** The place a keyword rule names, when the rule has one. */
  rulePlace: NamedPlace | null;
  /** The stop's reverse-geocoded street address, when the lookup had one. */
  address?: { address: string | null; city: string | null } | null;
  /** The event is only on the stop's day: the title may name the place too, nothing else counts. */
  sameDay?: boolean;
}

export interface PlaceVerdict {
  match: PlaceMatch;
  at: Located;
  placeId: string | null;
  distanceM: number;
}

/** The place an event names beside the stop, by the plan's order, or null (context only). */
export function placeMatch(
  event: CalendarEvent,
  stop: StopSpan,
  evidence: PlaceEvidence
): PlaceVerdict | null {
  if (evidence.geocoded && !evidence.sameDay) {
    const d = metersBetween(evidence.geocoded, stop);
    if (d <= PLACE_MATCH_M)
      return { match: "geocoded", at: evidence.geocoded, placeId: null, distanceM: d };
  }
  const texts = [event.location, ...(evidence.sameDay ? [event.title] : [])].filter(
    (t): t is string => !!t
  );
  if (texts.length > 0) {
    for (const p of evidence.named) {
      const d = metersBetween(p, stop);
      const names = evidence.sameDay ? nameVariants(p.name) : [p.name];
      if (d <= PLACE_MATCH_M && texts.some((t) => names.some((n) => textNames(t, n))))
        return { match: "placeName", at: p, placeId: p.id, distanceM: d };
    }
  }
  if (event.location && addressNames(event.location, evidence.address ?? null))
    return { match: "placeName", at: stop, placeId: null, distanceM: 0 };
  if (evidence.rulePlace && !evidence.sameDay) {
    const d = metersBetween(evidence.rulePlace, stop);
    if (d <= PLACE_MATCH_M)
      return {
        match: "rulePlace",
        at: evidence.rulePlace,
        placeId: evidence.rulePlace.id,
        distanceM: d,
      };
  }
  return null;
}

/** Minutes the event and the stop share (0 when they only start near each other). */
export function overlapMinutes(event: CalendarEvent, stop: StopSpan): number {
  const ms = Math.min(event.endMs, stop.untilMs) - Math.max(event.startMs, stop.fromMs);
  return Math.max(0, Math.round(ms / 60_000));
}
