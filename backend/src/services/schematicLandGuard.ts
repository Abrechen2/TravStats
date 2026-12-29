import logger from "../utils/logger";
import { haversineKm } from "../shared/geo/haversine";
import { routeMaxLandRun } from "./schematicPolyline";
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
/** Fine-grid padding tried in turn: 0.25, 1 and 2 degrees. */
const LAND_GUARD_PAD_CELLS = [10, 40, 80];

type LocalFine = (
  dep: SchematicRoutePort,
  arr: SchematicRoutePort,
  padCells?: number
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
  for (const pad of LAND_GUARD_PAD_CELLS) {
    const local = localFine(dep, arr, pad);
    if (local !== null && !crosses(local.route)) return local.route;
  }
  // A long leg that the fine grid cannot repair keeps its lane-graph route: the
  // graph is the better evidence over hundreds of km (Kiel -> Oslo round Denmark,
  // Genoa -> Venice round Italy), and the 2.7 km raster misses narrow straits.
  if (chordKm >= SHORT_LEG_KM) return route;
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
