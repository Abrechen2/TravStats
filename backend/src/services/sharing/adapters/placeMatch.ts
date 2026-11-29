import type { DbTransaction } from "../../../db";
import { haversineKm } from "../../../shared/geo/haversine";
import { PLACE_FACT_FIELDS, type PlaceFacts } from "../facts";

/**
 * Which of an account's own places a shared visit's place IS (owner, 2026-11-29): the same name
 * (or local name) within `PLACE_MATCH_M`. A miss creates a user place from the shared facts. A
 * match is never renamed or moved — the account's own place keeps what its owner wrote.
 */
export const PLACE_MATCH_M = 300;
/** A latitude window wider than `PLACE_MATCH_M` anywhere, for the pre-filter. */
const LAT_WINDOW_DEG = 0.005;

const norm = (s: string | null | undefined): string =>
  (s ?? "").normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();

interface Candidate {
  id: string;
  name: string;
  localName: string | null;
  category: string;
  lat: number;
  lon: number;
  externalRef: string | null;
}

function namesMatch(a: Candidate, place: PlaceFacts): boolean {
  const theirs = new Set([norm(place.name), norm(place.localName)].filter(Boolean));
  return [norm(a.name), norm(a.localName)].some((n) => n !== "" && theirs.has(n));
}

/** The account's places that are `place`, best first: same source ref, same category, nearest. */
export async function matchingPlaces(
  c: DbTransaction,
  userId: string,
  place: PlaceFacts
): Promise<string[]> {
  const lonWindow = LAT_WINDOW_DEG / Math.max(Math.cos((place.lat * Math.PI) / 180), 0.01);
  const rows: Candidate[] = await c.place.findMany({
    where: {
      userId,
      lat: { gte: place.lat - LAT_WINDOW_DEG, lte: place.lat + LAT_WINDOW_DEG },
      lon: { gte: place.lon - lonWindow, lte: place.lon + lonWindow },
    },
    select: {
      id: true,
      name: true,
      localName: true,
      category: true,
      lat: true,
      lon: true,
      externalRef: true,
    },
  });
  const scored = rows
    .map((r) => ({ r, m: haversineKm(r, place) * 1000 }))
    .filter(({ r, m }) => m <= PLACE_MATCH_M && namesMatch(r, place));
  const rank = ({ r, m }: { r: Candidate; m: number }) =>
    (place.externalRef && r.externalRef === place.externalRef ? 0 : 2) +
    (r.category === place.category ? 0 : 1) +
    m / (PLACE_MATCH_M * 10);
  return scored.sort((a, b) => rank(a) - rank(b)).map(({ r }) => r.id);
}

/** The account's place for `place`: a match, else a new user place from the shared facts. */
export async function resolvePlace(
  c: DbTransaction,
  userId: string,
  place: PlaceFacts
): Promise<string> {
  const [match] = await matchingPlaces(c, userId, place);
  if (match) return match;
  const data = Object.fromEntries(PLACE_FACT_FIELDS.map((f) => [f, place[f] ?? null])) as Record<
    string,
    unknown
  >;
  // A source ref the account already holds on another place would collide; the name and
  // position are what made this one, so the ref is left off rather than guessed.
  if (data.externalRef) {
    const taken = await c.place.findFirst({
      where: { userId, externalRef: data.externalRef as string },
      select: { id: true },
    });
    if (taken) data.externalRef = null;
  }
  const created = await c.place.create({
    data: { ...(data as unknown as PlaceFacts), category: place.category || "other", userId },
    select: { id: true },
  });
  return created.id;
}
