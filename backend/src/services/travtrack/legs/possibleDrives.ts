import { distanceM } from "../classify";
import type { SafeSpan } from "../readSafe";
import type { Leg, Stop } from "./types";

/**
 * A "possible drive": two stops that lie apart with no fix at all between them. The phone was
 * silent while the owner moved (prod 09.12.2026: a morning drive whose fixes had not arrived, so
 * the day showed a stay at home and a stay at work and nothing between). The day says THAT a
 * journey probably happened, never how: no route is drawn, the mode stays unknown, and the
 * distance is the straight line, a lower bound.
 *
 * Fail closed: nothing is made where any fix lies in the gap, a privacy cut, a deleted range or a pause lies in the gap
 * (the silence is then not the phone's), where a stop runs past the day's edge, where the stops
 * lie closer than `POSSIBLE_MIN_M`, or where the straight line could not have been covered in
 * the time (`POSSIBLE_MAX_MPS`: that is a flight or a bad fix, not a drive).
 */
export const POSSIBLE_MIN_M = 1000;
export const POSSIBLE_MAX_MPS = 45;
export const POSSIBLE_MAX_GAP_MS = 12 * 60 * 60_000;

export function withPossibleDrives(
  legs: readonly Leg[],
  stops: readonly Stop[],
  read: Pick<SafeSpan, "segments" | "deleted" | "paused" | "removedAtMs">
): Leg[] {
  const sorted = [...stops].sort((a, b) => a.fromMs - b.fromMs);
  const made: Leg[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const [a, b] = [sorted[i], sorted[i + 1]];
    const gapMs = b.fromMs - a.untilMs;
    if (gapMs <= 0 || gapMs > POSSIBLE_MAX_GAP_MS || a.openEnd || b.openStart) continue;
    if (legs.some((l) => l.fromMs < b.fromMs && l.untilMs > a.untilMs)) continue;
    const touches = (s: { fromMs: number; untilMs: number }) =>
      s.fromMs < b.fromMs && s.untilMs > a.untilMs;
    if (read.deleted.some(touches) || read.paused.some(touches)) continue;
    if ((read.removedAtMs ?? []).some((t) => t >= a.untilMs && t <= b.fromMs)) continue;
    // A stretch too short to be a leg (`MIN_LEG_M`) is still a fix: the phone was not silent.
    if (read.segments.some((seg) => seg.some((p) => p[0] > a.untilMs && p[0] < b.fromMs))) continue;
    const straight = distanceM(a.anchor, b.anchor);
    if (straight < POSSIBLE_MIN_M || straight / (gapMs / 1000) > POSSIBLE_MAX_MPS) continue;
    made.push({
      id: `${a.untilMs}-${b.fromMs}`,
      fromMs: a.untilMs,
      untilMs: b.fromMs,
      mode: "unknown",
      modeSource: "auto",
      modeInferred: false,
      confidence: "low",
      entryRef: null,
      distanceM: straight,
      durationMs: gapMs,
      movingMs: null,
      avgSpeedMps: null,
      maxSpeedMps: null,
      ascentM: null,
      descentM: null,
      bounds: [
        Math.min(a.anchor.lon, b.anchor.lon),
        Math.min(a.anchor.lat, b.anchor.lat),
        Math.max(a.anchor.lon, b.anchor.lon),
        Math.max(a.anchor.lat, b.anchor.lat),
      ],
      ranges: [],
      possible: true,
    });
  }
  return made.length === 0 ? [...legs] : [...legs, ...made].sort((x, y) => x.fromMs - y.fromMs);
}
