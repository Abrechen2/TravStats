import { catmullRomSpline } from "./catmullRom";
import { seaPassage, km, type Passage, type Point } from "./schematicCoast";
import { routeFineLocal } from "./schematicLocalRoute";
import type { SchematicRoute } from "./schematicRouter";

// Search only around the failed stretches. A long voyage can have several
// unrelated coastal cuts separated by hundreds of km of good shipping lane.
// One deterministic work allowance covers all stretches and box sizes.
const VISITS = 30000;
const MAX_ATTEMPTS = 24;

function repair(
  line: Point[],
  fine: Uint8Array,
  clear: Passage,
  budget: { visits: number; attempts: number }
): Point[] | null {
  const out = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const a = out[out.length - 1];
    if (clear(a, line[i])) {
      out.push(line[i]);
      continue;
    }
    // A resampled waypoint can itself be inland. Span the entire bad
    // stretch, never snap to an inland intermediate point.
    while (i + 1 < line.length && !clear(line[i], line[i + 1])) i++;
    const b = line[i];
    if (clear(a, b)) {
      out.push(b);
      continue;
    }
    let path: Point[] | null = null;
    for (const [pad, scale] of [
      [16, 1],
      [48, 3],
      [120, 1],
      [96, 6],
    ]) {
      if (++budget.attempts > MAX_ATTEMPTS || budget.visits <= 0) return null;
      // On a long cut reserve work for the wide detour instead of
      // exhausting the budget looking for a narrow channel.
      const limit = Math.min(budget.visits, scale === 3 && km(a, b) > 200 ? 4000 : VISITS);
      const local = { visits: limit };
      path = routeFineLocal(
        fine,
        { lon: a[0], lat: a[1] },
        { lon: b[0], lat: b[1] },
        pad,
        local,
        clear,
        scale
      );
      budget.visits -= limit - local.visits;
      if (path) break;
    }
    if (!path) return null;
    out.push(...path.slice(1));
  }
  return out;
}

// Keep the familiar curve on open water. For each unsafe span keep the
// checked straight segment instead. Only the resulting vertices go to the
// store, distance calculator and map. Dense fine-grid tracks need no spline.
function smooth(route: SchematicRoute, clear: Passage): SchematicRoute {
  const { waypoints: line, protectedPrefixCount: prefix, protectedSuffixCount: suffix } = route;
  const start = Math.max(0, prefix - 1);
  const end = line.length - Math.max(0, suffix - 1);
  const middle = line.slice(start, end);
  if (middle.length < 3 || middle.length > 256 || route.method === "local_fine") return route;
  const samples = 6;
  const curve = catmullRomSpline(middle, samples);
  const out = line.slice(0, start);
  for (let i = 0; i < middle.length - 1; i++) {
    out.push(middle[i]);
    const span = curve.slice(i * samples, (i + 1) * samples + 1);
    if (span.every((p, j) => j === 0 || (Math.abs(p[1]) <= 90 && clear(span[j - 1], p))))
      out.push(...span.slice(1, -1));
  }
  out.push(...line.slice(end - 1));
  return { ...route, waypoints: out };
}

export async function guardLandCrossing(
  route: SchematicRoute,
  fine: Uint8Array | null
): Promise<SchematicRoute> {
  const line = route.waypoints;
  const dep = line[0],
    arr = line[line.length - 1];
  const direct: SchematicRoute = {
    waypoints: [dep, arr],
    protectedPrefixCount: 0,
    protectedSuffixCount: 0,
    routed: false,
    method: "direct",
  };
  if (!fine) return route; // Only the synthetic coarse-grid test fixture omits it.
  const clear = await seaPassage(fine, dep, arr);
  const clean = (points: Point[]) => points.every((p, i) => !i || clear(points[i - 1], p));
  if (route.routed && clean(line)) return smooth(route, clear);
  // Short grid detours may be longer than the whole crossing.
  const short = km(dep, arr) < 150 && !route.protectedPrefixCount && !route.protectedSuffixCount;
  const budget = { visits: VISITS, attempts: 0 };
  let path = repair(short || !route.routed ? [dep, arr] : line, fine, clear, budget);
  // An intermediate waypoint can sit in a disconnected bay. Try
  // skipping the anchors with only the remaining work allowance.
  const retry = !path && !short && route.routed && line.length > 2;
  if (retry) path = repair([dep, arr], fine, clear, budget);
  if (!path || !clean(path)) return direct;
  return smooth(
    {
      waypoints: path,
      protectedPrefixCount: 0,
      protectedSuffixCount: 0,
      routed: true,
      method: retry || short || !route.routed ? "local_fine" : route.method,
    },
    clear
  );
}
