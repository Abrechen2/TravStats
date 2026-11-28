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

/** The line facts a pair must not compare when the home sent the entry without its lines. */
export const omittedLineFacts = (entity: WireEntry["entity"]): readonly string[] =>
  LINE_FACTS[entity] ?? [];
