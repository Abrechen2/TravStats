import logger from "../utils/logger";
import { haversineKm } from "../shared/geo/haversine";
import { routeLandStats, routeMaxLandRun } from "./schematicPolyline";
import type { SchematicRoute } from "./schematicRouter";
import type { SchematicRoutePort } from "./schematicPortApproaches";

/** Longest land run (0.05 degree samples) a smooth part of a route may hold. */
const MAX_LAND_RUN_SAMPLES = 1;
/** A port's own raster cell is often land; samples this close are not judged.
 * Capped at a fifth of the leg: a flat 0.1 degrees hid every land hit of the
 * 21 km Ponta Delgada -> Vila Franca leg. */
const PORT_NEAR_MAX_DEG = 0.1;
const PORT_NEAR_CHORD_SHARE = 0.2;
const KM_PER_DEGREE = 111;
/** Below this chord an unrepairable land crossing is drawn as a plain chord. */
const SHORT_LEG_KM = 150;
/** Fine-grid visits one leg may spend over all its attempts, ~5 us each (measured):
 * a short leg needs at most ~46k (its widest box), a long one gets 100k because
 * a failed search is pure cost; at 640k a random 1000-leg cold batch took 26 s. */
const SHORT_LEG_VISITS = 60_000;
const LONG_LEG_VISITS = 100_000;
/** Fine-grid padding tried in turn: 0.25, 1 and 2 degrees. */
const LAND_GUARD_PAD_CELLS = [10, 40, 80];

type LocalFine = (
  dep: SchematicRoutePort,
  arr: SchematicRoutePort,
  padCells?: number,
  budget?: { visits: number }
) => { route: SchematicRoute } | null;

/**
 * A short leg must not claim `routed` for a line over land (companion#149:
 * Pointe-a-Pitre -> Roseau came back as a two-point chord over Dominica from
 * the 1 degree grid, the coast-buffer pass finding no offshore point). A
 * land-free fine local water path replaces it; failing that the leg is marked
 * `direct`, which the clients draw as an unrouted line.
 */
export function guardLandCrossing(
  dep: SchematicRoutePort,
  arr: SchematicRoutePort,
  route: SchematicRoute,
  fine: Uint8Array | null,
  localFine: LocalFine
): SchematicRoute {
  if (!route.routed || fine === null) return route;
  const chordKm = haversineKm(dep, arr);
  const nearDeg = Math.min(PORT_NEAR_MAX_DEG, (chordKm / KM_PER_DEGREE) * PORT_NEAR_CHORD_SHARE);
  const crosses = (r: SchematicRoute) =>
    routeMaxLandRun(fine, r.waypoints, r.protectedPrefixCount, r.protectedSuffixCount, nearDeg) >
    MAX_LAND_RUN_SAMPLES;
  if (!crosses(route)) return route;
  // The default box (0.25 degrees round the ports) is too tight to go round an
  // island such as Basse-Terre; widen it before giving up.
  // One visit budget for all attempts of this leg, and a single box for a long
  // leg, so a request (or a batch of uncached legs) stays bounded.
  const budget = { visits: chordKm >= SHORT_LEG_KM ? LONG_LEG_VISITS : SHORT_LEG_VISITS };
  const pads = chordKm >= SHORT_LEG_KM ? LAND_GUARD_PAD_CELLS.slice(0, 1) : LAND_GUARD_PAD_CELLS;
  for (const pad of pads) {
    const local = localFine(dep, arr, pad, budget);
    if (local !== null && !crosses(local.route)) return local.route;
  }
  // A long leg that the fine grid cannot repair keeps its lane-graph route: the
  // graph is the better evidence over hundreds of km (Kiel -> Oslo round Denmark,
  // Genoa -> Venice round Italy), and the 2.7 km raster misses narrow straits.
  if (chordKm >= SHORT_LEG_KM) return route;
  // The Elbe and the Kiel Canal are water the raster calls land, so the lane route
  // of Hamburg -> Kiel shows land on the fine mask. Drawing the chord there would
  // cross Schleswig-Holstein: a multi-point lane route stays unless the chord has
  // a smaller land share. A grid or two-point line has no such evidence and becomes the chord.
  if (route.method === "maritime_graph" && route.waypoints.length > 2) {
    const chord: [number, number][] = [
      [dep.lon, dep.lat],
      [arr.lon, arr.lat],
    ];
    const chordStats = routeLandStats(fine, chord, 0, 0, nearDeg);
    const laneStats = routeLandStats(
      fine,
      route.waypoints,
      route.protectedPrefixCount,
      route.protectedSuffixCount,
      nearDeg
    );
    // Compared as a share of the line: a lane route is far longer than the chord.
    const share = (st: { landSamples: number; samples: number }) =>
      st.samples === 0 ? 0 : st.landSamples / st.samples;
    if (share(laneStats) <= share(chordStats)) return route;
  }
  logger.warn(
    { operation: "schematic_router_land_crossing", method: route.method },
    "short sea route crosses land and no water path was found; drawn as a plain chord"
  );
  // The plain chord: the old waypoints are the line that crosses land, and the
  // map draws whatever it is given.
  return {
    waypoints: [
      [dep.lon, dep.lat],
      [arr.lon, arr.lat],
    ],
    protectedPrefixCount: 0,
    protectedSuffixCount: 0,
    routed: false,
    method: "direct",
  };
}
