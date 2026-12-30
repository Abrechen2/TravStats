import type { StoredPoint } from "../../tripRecording/segments";
import { privacySafeStretches } from "../../tripRecording/privacySafe";
import { distanceM, type ZoneCircle } from "../classify";
import type { SafeSpan } from "../readSafe";
import { CHAIN_MIN_MINUTES, CHAIN_RADIUS_M } from "../visits/chainRadius";

/**
 * "Clean up" for a day spent at one place (forgejo#451): in and out of a
 * building, the recorded line becomes a scribble of kilometres nobody walked.
 * A stay is the chain rule's own — at least `CHAIN_MIN_MINUTES` within
 * `CHAIN_RADIUS_M` — and all its vertices are drawn on one spot, their median.
 *
 * A short jump out of the radius and back belongs to the stay only if it looks
 * like the receiver and not the person: at most `JITTER_MAX_FIXES` fixes within
 * `JITTER_MAX_MS`, reached faster than anyone walks or reported as coarse.
 * A walk, a drive or an errand stays exactly as recorded.
 *
 * Nothing is stored and no point is changed: a new array of the same shape comes
 * back, so point ids, details and leg ranges stay aligned.
 */

const STAY_MS = CHAIN_MIN_MINUTES * 60_000;
const JITTER_MAX_MS = 3 * 60_000;
const JITTER_MAX_FIXES = 3;
/** About 11 km/h. */
const JITTER_SPEED_MPS = 3;
/** After a run that was no stay, the next anchor is at least this much later (bounds the work). */
const RETRY_STEP_MS = 30_000;

type Spot = { lat: number; lon: number };
const spotOf = (p: StoredPoint): Spot => ({ lat: p[1], lon: p[2] });
const within = (spot: Spot, p: StoredPoint) => distanceM(spot, spotOf(p)) <= CHAIN_RADIUS_M;

const speedMps = (a: StoredPoint, b: StoredPoint) =>
  b[0] > a[0] ? distanceM(spotOf(a), spotOf(b)) / ((b[0] - a[0]) / 1000) : 0;

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** The index the line is back inside at, when `out` begins a jump; null when it really left. */
function returnOfJump(
  segment: readonly StoredPoint[],
  anchor: Spot,
  last: number,
  out: number
): number | null {
  const end = Math.min(segment.length, out + JITTER_MAX_FIXES + 1);
  for (let back = out + 1; back < end; back++) {
    if (!within(anchor, segment[back])) continue;
    if (segment[back][0] - segment[last][0] > JITTER_MAX_MS) return null;
    const jumped =
      speedMps(segment[last], segment[out]) > JITTER_SPEED_MPS ||
      speedMps(segment[back - 1], segment[back]) > JITTER_SPEED_MPS ||
      segment.slice(out, back).some((p) => p[3] !== null && p[3] > CHAIN_RADIUS_M);
    return jumped ? back : null;
  }
  return null;
}

/** The last vertex of the run that stays at `anchor` from `from` on, and its inside vertices. */
function runFrom(
  segment: readonly StoredPoint[],
  from: number,
  anchor: Spot
): { last: number; inside: StoredPoint[] } {
  let last = from;
  const inside = [segment[from]];
  for (let k = from + 1; k < segment.length; k++) {
    const back = within(anchor, segment[k]) ? k : returnOfJump(segment, anchor, last, k);
    if (back === null) break;
    inside.push(segment[back]);
    last = back;
    k = back;
  }
  return { last, inside };
}

const centreOf = (points: readonly StoredPoint[]): Spot => ({
  lat: median(points.map((p) => p[1])),
  lon: median(points.map((p) => p[2])),
});

export function collapseSegment(
  segment: readonly StoredPoint[],
  circles: readonly ZoneCircle[]
): StoredPoint[] {
  const out = segment.map((p) => [...p] as StoredPoint);
  let i = 0;
  while (i < segment.length) {
    let run = runFrom(segment, i, spotOf(segment[i]));
    // The first fix may sit at the edge of the place: look once more from the middle.
    if (run.inside.length > 2 && within(centreOf(run.inside), segment[i])) {
      const centred = runFrom(segment, i, centreOf(run.inside));
      if (centred.last > run.last) run = centred;
    }
    if (segment[run.last][0] - segment[i][0] < STAY_MS || run.inside.length < 3) {
      const next = segment.findIndex((p, k) => k > i && p[0] >= segment[i][0] + RETRY_STEP_MS);
      i = next < 0 ? segment.length : next;
      continue;
    }
    const { lat, lon } = centreOf(run.inside);
    const moved = out.slice(i, run.last + 1).map((p): StoredPoint => [p[0], lat, lon, p[3]]);
    // Fail closed: a spot, or a step to it, that a privacy zone would cut is not drawn.
    const line = [
      ...out.slice(Math.max(0, i - 1), i),
      ...moved,
      ...out.slice(run.last + 1, run.last + 2),
    ];
    const safe = privacySafeStretches([line], circles);
    if (safe.length === 1 && safe[0].length === line.length) out.splice(i, moved.length, ...moved);
    i = run.last + 1;
  }
  return out;
}

/**
 * The read with the stays of the chosen intervals collapsed: the same shape,
 * and a `rowOf` that knows the moved vertices as the stored points they are.
 */
export function collapsedRead<T extends Pick<SafeSpan, "segments" | "rowOf" | "circles">>(
  read: T,
  intervals: ReadonlyArray<{ fromMs: number; untilMs: number }>
): T {
  if (intervals.length === 0) return read;
  const chosen = (t: number) => intervals.some((i) => t >= i.fromMs && t < i.untilMs);
  const original = new Map<StoredPoint, StoredPoint>();
  const segments = read.segments.map((segment) => {
    const collapsed = collapseSegment(segment, read.circles);
    return segment.map((p, k) => {
      if (!chosen(p[0])) return p;
      const moved = collapsed[k];
      original.set(moved, p);
      return moved;
    });
  });
  return { ...read, segments, rowOf: (p) => read.rowOf(original.get(p) ?? p) };
}
