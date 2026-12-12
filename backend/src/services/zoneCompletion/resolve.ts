import { createHash } from "crypto";

import { TzUnresolvedError } from "../../shared/time/errors";
import { toLocal } from "../../shared/time/instant";
import { isValidZone } from "../../shared/time/zonedParts";
import { resolveZone } from "../../shared/time/zoneOf";
import type { Columns } from "./types";

/**
 * The zone of a place for the zone completion: the one resolver (ADR 0002 D2), plus the two
 * checks the review asked for before a zone is written —
 *
 * - catalogue vs coordinates: an airport or port whose catalogue zone shows a different clock
 *   than geo-tz at its own coordinates (Arizona vs the Navajo Nation, an Indiana county) is a
 *   conflict, not a choice the job makes;
 * - the neighbourhood: a coordinate-only place whose clock differs a couple of kilometres away
 *   sits on a border, and a hotel's or a stop's stored position is not precise enough to pick a
 *   side.
 *
 * Both compare OFFSETS at the entry's own instants (or, without one, at a winter and a summer
 * instant of the year), so two names for one clock (`Asia/Calcutta`, `Asia/Kolkata`) agree.
 */

/** About two kilometres: the precision a hotel's or a stop's stored position can claim. */
const NEIGHBOUR_DEG = 0.02;
const NEIGHBOURS: ReadonlyArray<[number, number]> = [
  [NEIGHBOUR_DEG, 0],
  [-NEIGHBOUR_DEG, 0],
  [0, NEIGHBOUR_DEG],
  [0, -NEIGHBOUR_DEG],
];

export interface ProbePlace {
  catalogueZone?: string | null;
  lat?: number | null;
  lon?: number | null;
}

export type ProbeResult =
  | { kind: "zone"; zone: string; source: "catalogue" | "coordinates" | "chosen" }
  | { kind: "conflict"; candidates: string[] }
  | { kind: "none" };

const DEFAULT_PROBES = (): Date[] => {
  const year = new Date().getUTCFullYear();
  return [new Date(Date.UTC(year, 0, 15, 12)), new Date(Date.UTC(year, 6, 15, 12))];
};

function sameClock(a: string, b: string, at: readonly Date[]): boolean {
  if (a === b) return true;
  return at.every((instant) => toLocal(instant, a).offset === toLocal(instant, b).offset);
}

/** A coordinate's zone, or null where geo-tz names none. A lookup that cannot run throws. */
function coordinateZone(lat: number, lon: number): string | null {
  try {
    return resolveZone({ lat, lon }).zone;
  } catch (error) {
    if (error instanceof TzUnresolvedError) return null;
    throw error;
  }
}

/**
 * `0,0` is what imports mean by "no position" (as in the phase-3b backfill). `instants` are the
 * entry's own times; empty means "compare at a winter and a summer instant".
 */
export function probeZone(place: ProbePlace, instants: readonly Date[] = []): ProbeResult {
  const at = instants.length > 0 ? instants : DEFAULT_PROBES();
  const placeholder = place.lat === 0 && place.lon === 0;
  const hasPosition =
    !placeholder && typeof place.lat === "number" && typeof place.lon === "number";
  const own = hasPosition ? coordinateZone(place.lat as number, place.lon as number) : null;
  const catalogue = isValidZone(place.catalogueZone) ? place.catalogueZone : null;

  if (catalogue) {
    if (own && !sameClock(catalogue, own, at)) {
      return { kind: "conflict", candidates: [catalogue, own] };
    }
    return { kind: "zone", zone: catalogue, source: "catalogue" };
  }
  if (!own) return { kind: "none" };
  const differing = new Set<string>();
  for (const [dLat, dLon] of NEIGHBOURS) {
    const near = coordinateZone((place.lat as number) + dLat, (place.lon as number) + dLon);
    if (near && !sameClock(own, near, at)) differing.add(near);
  }
  if (differing.size > 0) return { kind: "conflict", candidates: [own, ...differing] };
  return { kind: "zone", zone: own, source: "coordinates" };
}

/** A JSON-safe column value: an instant as its ISO string. */
export const col = (value: Date | string | number | boolean | null | undefined) =>
  value instanceof Date ? value.toISOString() : (value ?? null);

/** Stable over key order: the apply compares the hash of a fresh read with the dry run's. */
export function hashColumns(columns: Columns): string {
  const keys = Object.keys(columns).sort();
  const text = JSON.stringify(keys.map((k) => [k, columns[k]]));
  return createHash("sha256").update(text).digest("hex");
}

/** The UTC days of these instants (or `YYYY-MM-DD` days), distinct and sorted. */
export function utcDays(values: ReadonlyArray<Date | string | null | undefined>): string[] {
  const out = new Set<string>();
  for (const v of values) {
    if (!v) continue;
    const iso = v instanceof Date ? v.toISOString() : v;
    if (/^\d{4}-\d{2}-\d{2}/.test(iso)) out.add(iso.slice(0, 10));
  }
  return [...out].sort();
}

/** `YYYY-MM-DDTHH:mm` of an instant at a zone; the UTC clock without one (what the wire shows). */
export function localMinute(instant: Date | null, zone: string | null): string | null {
  if (!instant) return null;
  return zone ? toLocal(instant, zone).local.slice(0, 16) : instant.toISOString().slice(0, 16);
}

/** `YYYY-MM-DDTHH:mm` of a legacy fake-UTC column: its UTC components ARE the wall clock. */
export const wallMinute = (fake: Date | null): string | null =>
  fake ? fake.toISOString().slice(0, 16) : null;
