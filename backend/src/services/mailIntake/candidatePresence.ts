/**
 * Is the booking a scan candidate confirms already in TravStats? Owner report 2026-11-29: the
 * missing-bookings list showed confirmations for flights and stays that were long entered,
 * because only an exact booking reference in the subject counted as "already there".
 *
 * Header-only, two matches beside the reference (`candidateMatch.ts`):
 * - a flight on the subject's travel day (±2 days) whose flight number the subject names, or
 *   flights that day whose departure and arrival airports (code or city) it names ("Vielen Dank für Ihre Buchung | von München nach Wien am
 *   17 Februar 2024"); without a date in the subject only the flight number counts, and only
 *   for a flight within a few days of the mail;
 * - a stay whose lodging name the subject names ("Ihre Buchung ist bestätigt: Hotel Belair"),
 *   with its check-in on the subject's date or, without one, in the year after the mail — and
 *   then only a stay no other day's confirmation has already accounted for (`claims`).
 *
 * A miss means "not proven present", never "missing for sure". Both sides are read once per
 * scan or reclassify run.
 */
import { prisma } from "../../db";
import { normalizeText } from "./prefilter";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A booking mail arrives up to a year before the stay and a few days after the check-in. */
const STAY_WINDOW = { beforeMs: 3 * DAY_MS, afterMs: 400 * DAY_MS };
/** Without a date in the subject a flight number alone matches a flight this close to the mail. */
const NUMBER_ONLY_WINDOW_MS = 3 * DAY_MS;
/** A subject day is a calendar day; a departure is an instant that may sit a day either side in UTC. */
const DATE_SLACK_MS = 2 * DAY_MS;
const MIN_NAME_KEY = 6;
const MIN_CITY_KEY = 4;

interface Endpoint {
  code: string | null;
  cities: string[];
}

interface KnownFlight {
  number: string | null;
  at: number;
  dep: Endpoint;
  arr: Endpoint;
}

interface KnownStay {
  nameKey: string;
  at: number;
}

export interface Presence {
  flights: KnownFlight[];
  stays: KnownStay[];
  /**
   * Which stay a dateless confirmation already accounted for, and on which day that mail came
   * (index → UTC day). Deliberately stateful within one run: a stay answers for one booking —
   * the same mail sent twice that day — so a second reservation at the same house on another
   * day stays missing instead of hiding behind the first.
   */
  claims: Map<number, number>;
}

/** Normalised words separated by single spaces, a parenthesis dropped ("Helsinki (Vantaa)"). */
const wordsOf = (value: string): string =>
  ` ${normalizeText(value.replace(/\([^)]*\)/g, " "))
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;

/** The subject's words with German city names replaced by the catalogue's English ones. */
const subjectWords = (subject: string): string =>
  Object.entries(EXONYMS).reduce(
    (text, [de, en]) => text.replaceAll(` ${de} `, ` ${en} `),
    wordsOf(subject)
  );

const alnumKey = (value: string | null | undefined): string =>
  normalizeText(value ?? "").replace(/[^a-z0-9]/g, "");

const numberKey = (value: string | null | undefined): string | null => {
  const key = (value ?? "").replace(/\s+/g, "").toUpperCase();
  return /^[A-Z0-9]{2}\d{1,4}$/.test(key) ? key.replace(/^([A-Z0-9]{2})0+(\d)/, "$1$2") : null;
};

export interface PresenceRows {
  flights: Array<{
    flightNumber: string | null;
    departureTime: Date | null;
    depIata: string | null;
    arrIata: string | null;
  }>;
  airports: Array<{ iata: string | null; city: string | null; municipalityName: string | null }>;
  stays: Array<{ checkIn: Date | null; lodgingName: string | null }>;
}

/** The match index from raw rows (kept apart from the reads so a measurement can reuse it). */
export function buildPresence(rows: PresenceRows): Presence {
  const cityOf = new Map<string, string[]>();
  for (const a of rows.airports) {
    if (!a.iata) continue;
    const names = [a.city, a.municipalityName]
      .map((n) => wordsOf(n ?? "").trim())
      .filter((n) => n.length >= MIN_CITY_KEY);
    cityOf.set(a.iata, [...(cityOf.get(a.iata) ?? []), ...names]);
  }
  const endpoint = (code: string | null): Endpoint => ({
    code,
    cities: code ? (cityOf.get(code) ?? []) : [],
  });
  return {
    flights: rows.flights
      .filter((f) => f.departureTime)
      .map((f) => ({
        number: numberKey(f.flightNumber),
        at: f.departureTime!.getTime(),
        dep: endpoint(f.depIata),
        arr: endpoint(f.arrIata),
      })),
    stays: rows.stays
      .filter((s) => s.checkIn && alnumKey(s.lodgingName).length >= MIN_NAME_KEY)
      .map((s) => ({ nameKey: alnumKey(s.lodgingName), at: s.checkIn!.getTime() })),
    claims: new Map(),
  };
}

export async function loadPresence(userId: string): Promise<Presence> {
  const [flights, stays] = await Promise.all([
    prisma.flight.findMany({
      where: { userId },
      select: { flightNumber: true, departureTime: true, depIata: true, arrIata: true },
    }),
    prisma.lodgingStay.findMany({
      where: { userId },
      select: { checkIn: true, lodging: { select: { name: true } } },
    }),
  ]);
  const codes = [
    ...new Set(flights.flatMap((f) => [f.depIata, f.arrIata]).filter((c): c is string => !!c)),
  ];
  const airports = codes.length
    ? await prisma.airport.findMany({
        where: { iata: { in: codes } },
        select: { iata: true, city: true, municipalityName: true },
      })
    : [];
  return buildPresence({
    flights,
    airports,
    stays: stays.map((s) => ({ checkIn: s.checkIn, lodgingName: s.lodging?.name ?? null })),
  });
}

/**
 * German names of cities whose airports the catalogue stores in English ("München nach Wien"
 * against Munich and Vienna). Normalised form on both sides.
 */
const EXONYMS: Record<string, string> = {
  muenchen: "munich",
  wien: "vienna",
  luxemburg: "luxembourg",
  zuerich: "zurich",
  genf: "geneva",
  kopenhagen: "copenhagen",
  bruessel: "brussels",
  prag: "prague",
  warschau: "warsaw",
  krakau: "krakow",
  lissabon: "lisbon",
  athen: "athens",
  rom: "rome",
  mailand: "milan",
  venedig: "venice",
  neapel: "naples",
  florenz: "florence",
  nizza: "nice",
  sevilla: "seville",
  moskau: "moscow",
  bukarest: "bucharest",
  belgrad: "belgrade",
  peking: "beijing",
  tokio: "tokyo",
  singapur: "singapore",
  kairo: "cairo",
  "neu delhi": "new delhi",
  "frankfurt main": "frankfurt am main",
};

const MONTHS: Record<string, number> = {
  jan: 0,
  januar: 0,
  january: 0,
  feb: 1,
  februar: 1,
  february: 1,
  mar: 2,
  maerz: 2,
  marz: 2,
  march: 2,
  apr: 3,
  april: 3,
  mai: 4,
  may: 4,
  jun: 5,
  juni: 5,
  june: 5,
  jul: 6,
  juli: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  okt: 9,
  oct: 9,
  oktober: 9,
  october: 9,
  nov: 10,
  november: 10,
  dez: 11,
  dec: 11,
  dezember: 11,
  december: 11,
};
const MONTH_RE = Object.keys(MONTHS)
  .sort((a, b) => b.length - a.length)
  .join("|");

const fullYear = (y: string | undefined, receivedAt: Date | null, month: number, day: number) => {
  if (y) return y.length === 2 ? 2000 + Number(y) : Number(y);
  // No year: the first such day on or after a month before the mail.
  const base = receivedAt ?? new Date();
  const year = base.getUTCFullYear();
  const candidate = Date.UTC(year, month, day);
  return candidate < base.getTime() - 30 * DAY_MS ? year + 1 : year;
};

/** The travel day a subject names, as UTC midnight, or null. */
export function subjectDate(subject: string, receivedAt: Date | null): number | null {
  const s = normalizeText(subject);
  const numeric = /(?:^|[^0-9])(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?![0-9])/.exec(s);
  if (numeric) {
    const [, d, m, y] = numeric;
    return Date.UTC(fullYear(y, null, 0, 0), Number(m) - 1, Number(d));
  }
  const dayFirst = new RegExp(
    `(?:^|[^0-9])(\\d{1,2})\\.?\\s?(${MONTH_RE})(?![a-z])\\.?\\s?(\\d{4}|\\d{2})?(?![0-9])`
  ).exec(s);
  if (dayFirst) {
    const [, d, name, y] = dayFirst;
    const month = MONTHS[name];
    return Date.UTC(fullYear(y, receivedAt, month, Number(d)), month, Number(d));
  }
  const monthFirst = new RegExp(`(?:^|[^a-z])(${MONTH_RE})\\s(\\d{1,2})(?:,?\\s(\\d{4}))?`).exec(s);
  if (monthFirst) {
    const [, name, d, y] = monthFirst;
    const month = MONTHS[name];
    return Date.UTC(fullYear(y, receivedAt, month, Number(d)), month, Number(d));
  }
  return null;
}

const FLIGHT_NUMBER_RE = /(?:^|[^A-Z0-9])([A-Z0-9]{2})\s?(\d{1,4})(?![0-9])/g;
const CODE_RE = /(?:^|[^A-Z])([A-Z]{3})(?![A-Z])/g;

function subjectFlightNumbers(subject: string): Set<string> {
  const out = new Set<string>();
  for (const m of subject.matchAll(FLIGHT_NUMBER_RE)) {
    if (!/[A-Z]/.test(m[1])) continue;
    const key = numberKey(`${m[1]}${m[2]}`);
    if (key) out.add(key);
  }
  return out;
}

const nameAfterColon = (subject: string): string | null => {
  const i = subject.lastIndexOf(":");
  if (i < 0) return null;
  const key = alnumKey(subject.slice(i + 1));
  return key.length >= MIN_NAME_KEY ? key : null;
};

/** Whether the confirmation `subject` names a flight or stay `presence` already has. */
export function isPresent(
  subject: string | null,
  receivedAt: Date | null,
  presence: Presence
): boolean {
  if (!subject) return false;
  const day = subjectDate(subject, receivedAt);
  const numbers = subjectFlightNumbers(subject);
  const codes = new Set([...subject.matchAll(CODE_RE)].map((m) => m[1]));
  const words = subjectWords(subject);
  const received = receivedAt?.getTime() ?? null;

  const names = (e: Endpoint): boolean =>
    (e.code !== null && codes.has(e.code)) || e.cities.some((c) => words.includes(` ${c} `));
  let flightHit: boolean;
  if (day !== null) {
    const onDay = presence.flights.filter((f) => Math.abs(f.at - day) <= DATE_SLACK_MS);
    // Both ends, on one flight or on two connected legs of one itinerary (MUC-DFW flown via
    // FRA): a home airport alone names nearly every flight of the account, and an intermediate
    // airport named twice is no itinerary.
    flightHit =
      onDay.some((f) => f.number !== null && numbers.has(f.number)) ||
      onDay.some(
        (d) =>
          names(d.dep) &&
          onDay.some(
            (a) =>
              names(a.arr) &&
              d.dep.code !== a.arr.code &&
              (a === d || (d.arr.code !== null && d.arr.code === a.dep.code && d.at < a.at))
          )
      );
  } else {
    flightHit = presence.flights.some(
      (f) =>
        f.number !== null &&
        numbers.has(f.number) &&
        received !== null &&
        Math.abs(f.at - received) <= NUMBER_ONLY_WINDOW_MS
    );
  }
  if (flightHit) return true;

  const subjectKey = alnumKey(subject);
  const tail = nameAfterColon(subject);
  const named = (s: KnownStay): boolean =>
    subjectKey.includes(s.nameKey) || (tail !== null && s.nameKey.includes(tail));
  if (day !== null) {
    const i = presence.stays.findIndex((s) => named(s) && Math.abs(s.at - day) <= DATE_SLACK_MS);
    if (i < 0) return false;
    // A dated match accounts for its stay too, so a later dateless mail cannot reuse it.
    if (received !== null && !presence.claims.has(i)) {
      presence.claims.set(i, Math.floor(received / DAY_MS));
    }
    return true;
  }
  if (received === null) return false;
  const mailDay = Math.floor(received / DAY_MS);
  // The nearest named stay in the window that no other day's mail has accounted for.
  let best: number | null = null;
  presence.stays.forEach((s, i) => {
    if (!named(s)) return;
    if (s.at < received - STAY_WINDOW.beforeMs || s.at > received + STAY_WINDOW.afterMs) return;
    const claim = presence.claims.get(i);
    if (claim !== undefined && claim !== mailDay) return;
    if (best === null || s.at < presence.stays[best].at) best = i;
  });
  if (best === null) return false;
  presence.claims.set(best, mailDay);
  return true;
}
