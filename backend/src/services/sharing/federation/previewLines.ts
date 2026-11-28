import type { WireEntry } from "./wire/shapes";
import { LINE_FACTS } from "../linkEquivalence";

/**
 * The line points of an entry's facts, as the wire carries them (`C.geometry` codecs: nullable).
 * Cruise `legRoutes` are left alone: a hand-drawn line is short (≤ 64 points) and its waypoints
 * are not nullable on the wire.
 */
const LINE_KEYS = new Set([
  "actualRoute",
  "geometry",
  "waypoints",
  "segmentStarts",
  "cumulativeKm",
  "elevations",
]);

function stripLines(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripLines);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      LINE_KEYS.has(k) && v !== null && typeof v === "object" ? null : stripLines(v),
    ])
  );
}

/**
 * An offered entry without its lines on the map (rc.52: a camper trip's road legs made one entry
 * larger than a preview page). The dry run matches entries by their keys, days and places, never
 * by a line; the spoke leaves the entity's line facts out of the comparison for such an entry
 * (`LINE_FACTS`), so the missing line is neither a difference nor ever written as "theirs".
 */
export function withoutLines(entry: WireEntry): WireEntry {
  const facts = { ...entry.facts };
  for (const f of LINE_FACTS[entry.entity] ?? [])
    if (f !== "legRoutes" && f in facts)
      facts[f] = (stripLines({ [f]: facts[f] }) as Record<string, unknown>)[f];
  return { ...entry, facts };
}

/** Facts that ARE a line: without the line nothing is left to compare. */
const WHOLE_LINE = new Set(["actualRoute", "geometry", "tracks", "legRoutes"]);

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A pair whose offered entry came without its lines (Codex review): a fact that is only a line is
 * not compared; a fact that carries lines beside other facts (a road trip's legs: distance, mode,
 * duration) is compared without the lines, and where it still differs the offered legs take this
 * side's lines by position, so "theirs" never writes a leg without its line over one with it.
 */
export function compareWithoutLines(
  entity: WireEntry["entity"],
  conflicts: readonly string[],
  here: Record<string, unknown>,
  there: Record<string, unknown>
): { conflicts: string[]; there: Record<string, unknown> } {
  const lines = LINE_FACTS[entity] ?? [];
  const facts = { ...there };
  const kept = conflicts.filter((c) => {
    if (!lines.includes(c)) return true;
    if (WHOLE_LINE.has(c)) return false;
    if (sameJson(stripLines(here[c]), stripLines(there[c]))) return false;
    facts[c] = withLinesOf(here[c], there[c]);
    return true;
  });
  return { conflicts: kept, there: facts };
}

/** `there`'s legs with `here`'s lines by position, where `there` has none (same leg count only). */
function withLinesOf(here: unknown, there: unknown): unknown {
  if (!Array.isArray(here) || !Array.isArray(there) || here.length !== there.length) return there;
  return there.map((leg, i) => {
    const own = here[i] as Record<string, unknown> | undefined;
    if (!leg || typeof leg !== "object" || !own) return leg;
    const l = leg as Record<string, unknown>;
    return l.waypoints === null && own.waypoints != null ? { ...l, waypoints: own.waypoints } : l;
  });
}
