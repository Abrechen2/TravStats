/**
 * The northernmost and southernmost point of an account, over every domain
 * (companion#148; owner decision 2026-12-28: ports, places and stays count,
 * not only airports).
 *
 * Pure selection only — which rows are countable, and in which year, is decided
 * by the loader with each domain's own counting rule. `/stats/records` keeps its
 * flight-only `northernmost` untouched: an installed app renders that record's
 * `airportIata`, so a port answering there would show a code that is none.
 *
 * Abstention: no located candidate means `null`, never a zero latitude.
 */

export type FurthestPointKind = "airport" | "port" | "place" | "lodging";

export interface FurthestPoint {
  kind: FurthestPointKind;
  lat: number;
  lon: number;
  name: string | null;
  iata?: string;
  /** The caller's own place / lodging row. Absent for an airport or a port. */
  refId?: string;
  /** A lodging's latest counted stay: the app opens a stay, not a house. */
  stayId?: string;
  /** Counted entry behind an airport or port, when served by this version. */
  source?: { kind: "flight" | "cruise" | "ferry"; id: string };
}

export interface FurthestPoints {
  northernmost: FurthestPoint | null;
  southernmost: FurthestPoint | null;
}

const KIND_RANK: Record<FurthestPointKind, number> = { airport: 0, port: 1, place: 2, lodging: 3 };

const cmpText = (a: string | null | undefined, b: string | null | undefined): number =>
  (a ?? "") < (b ?? "") ? -1 : (a ?? "") > (b ?? "") ? 1 : 0;

/** Equal latitude: kind, then longitude, name, code, id — the same answer every call. */
function tieBreak(a: FurthestPoint, b: FurthestPoint): number {
  return (
    KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
    a.lon - b.lon ||
    cmpText(a.name, b.name) ||
    cmpText(a.iata, b.iata) ||
    cmpText(a.refId, b.refId) ||
    cmpText(a.source?.kind, b.source?.kind) ||
    cmpText(a.source?.id, b.source?.id)
  );
}

const located = (p: FurthestPoint): boolean =>
  Number.isFinite(p.lat) &&
  Number.isFinite(p.lon) &&
  Math.abs(p.lat) <= 90 &&
  Math.abs(p.lon) <= 180;

export function selectFurthestPoints(candidates: readonly FurthestPoint[]): FurthestPoints {
  let north: FurthestPoint | null = null;
  let south: FurthestPoint | null = null;
  for (const c of candidates) {
    if (!located(c)) continue;
    if (north === null || c.lat > north.lat || (c.lat === north.lat && tieBreak(c, north) < 0)) {
      north = c;
    }
    if (south === null || c.lat < south.lat || (c.lat === south.lat && tieBreak(c, south) < 0)) {
      south = c;
    }
  }
  return { northernmost: north, southernmost: south };
}
