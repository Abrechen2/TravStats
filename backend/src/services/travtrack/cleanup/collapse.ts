import type { StoredPoint } from "../../tripRecording/segments";
import { privacySafeStretches } from "../../tripRecording/privacySafe";
import { distanceM, type ZoneCircle } from "../classify";
import { badVertexIn } from "../legs/stops";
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
 * `JITTER_MAX_MS`, and either reported as coarse, or left AND rejoined in one
 * leap faster than anyone walks (a ride gets there step by step).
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
/** The share of a jump's full reach its first and its last step must each cover. */
const JITTER_LEAP_SHARE = 0.7;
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
    const away = segment.slice(out, back);
    const reach = Math.max(...away.map((p) => distanceM(anchor, spotOf(p))));
    const leap = (a: StoredPoint, b: StoredPoint) =>
      speedMps(a, b) > JITTER_SPEED_MPS &&
      distanceM(spotOf(a), spotOf(b)) >= reach * JITTER_LEAP_SHARE;
    const jumped =
      (leap(segment[last], segment[out]) && leap(segment[back - 1], segment[back])) ||
      away.some((p) => p[3] !== null && p[3] > CHAIN_RADIUS_M);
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

const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

/** The median spot; longitudes are taken relative to the first, so the date line is no seam. */
const centreOf = (points: readonly StoredPoint[]): Spot => {
  const ref = points[0][2];
  return {
    lat: median(points.map((p) => p[1])),
    lon: wrapLon(ref + median(points.map((p) => wrapLon(p[2] - ref)))),
  };
};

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
      // Forward from here only: a search from the start would make a large day quadratic.
      const retryAt = segment[i][0] + RETRY_STEP_MS;
      let next = i + 1;
      while (next < segment.length && segment[next][0] < retryAt) next += 1;
      i = next;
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
    if (safe.length === 1 && safe[0].length === line.length) {
      // Not `splice(...moved)`: a stay of weeks is too many arguments for the stack.
      moved.forEach((p, k) => (out[i + k] = p));
    }
    i = run.last + 1;
  }
  return out;
}

type Interval = { fromMs: number; untilMs: number };

/** Stretches are in time order: their ends say whether a chosen interval touches them. */
const touches = (segment: readonly StoredPoint[], intervals: readonly Interval[]) =>
  segment.length > 0 &&
  intervals.some((i) => segment[0][0] < i.untilMs && segment[segment.length - 1][0] >= i.fromMs);

/**
 * The read with the stays of the chosen intervals collapsed: the same shape,
 * and a `rowOf` that knows the moved vertices as the stored points they are.
 * Each interval's vertices are judged on their own, so a day comes out the same
 * whether it is read alone or as part of a longer span.
 */
export function collapsedRead<T extends Pick<SafeSpan, "segments" | "rowOf" | "circles">>(
  read: T,
  intervals: readonly Interval[]
): T {
  if (intervals.length === 0) return read;
  const original = new Map<StoredPoint, StoredPoint>();
  const segments = read.segments.map((segment) => {
    if (!touches(segment, intervals)) return segment;
    const out = [...segment];
    const moved = new Map<StoredPoint, StoredPoint>();
    for (const { fromMs, untilMs } of intervals) {
      const from = segment.findIndex((p) => p[0] >= fromMs && p[0] < untilMs);
      if (from < 0) continue;
      let to = from;
      while (to < segment.length && segment[to][0] < untilMs) to += 1;
      collapseSegment(segment.slice(from, to), read.circles).forEach((p, k) => {
        out[from + k] = p;
        moved.set(p, segment[from + k]);
      });
    }
    // The steps across an interval's edge were not judged above: fail closed on the whole.
    const safe = privacySafeStretches([out], read.circles);
    if (read.circles.length > 0 && (safe.length !== 1 || safe[0].length !== out.length))
      return segment;
    moved.forEach((from, to) => original.set(to, from));
    return out;
  });
  return { ...read, segments, rowOf: (p) => read.rowOf(original.get(p) ?? p) };
}

/**
 * For kilometres outside the day view: the chosen days lose their bad fixes first, as the day
 * view's read does, then are collapsed. Vertices of other days stay as read.
 */
export function cleanedForFigures<T extends Pick<SafeSpan, "segments" | "rowOf" | "circles">>(
  read: T,
  intervals: readonly Interval[]
): T {
  if (intervals.length === 0) return read;
  const chosen = (t: number) => intervals.some((i) => t >= i.fromMs && t < i.untilMs);
  const segments = read.segments.flatMap((segment) => {
    if (!touches(segment, intervals)) return [segment];
    const bad = badVertexIn(segment);
    const kept = segment.filter((p) => !(chosen(p[0]) && bad(p)));
    // Dropping a vertex makes a chord the points never had: the privacy cut once more.
    return privacySafeStretches([kept], read.circles).filter((s) => s.length > 0);
  });
  return collapsedRead({ ...read, segments }, intervals);
}
