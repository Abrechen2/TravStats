import logger from "../utils/logger";
import { haversineKm } from "../shared/geo/haversine";
import { routeMaxLandRun } from "./schematicPolyline";
import type { SchematicRoute } from "./schematicRouter";
import type { SchematicRoutePort } from "./schematicPortApproaches";

/** Longest land run (0.05 degree samples) a smooth part of a route may hold. */
const MAX_LAND_RUN_SAMPLES = 1;
/** A port's own raster cell is often land; samples this close are not judged. */
const PORT_NEAR_DEG = 0.1;
/** Fine-grid padding tried in turn: 0.25, 1 and 2 degrees. */
const LAND_GUARD_PAD_CELLS = [10, 40, 80];
/** Legs at or above this chord are left to the lane graph and 1 degree grid. */
const LAND_GUARD_MAX_KM = 150;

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
  if (haversineKm(dep, arr) >= LAND_GUARD_MAX_KM) return route;
  const crosses = (r: SchematicRoute) =>
    routeMaxLandRun(
      fine,
      r.waypoints,
      r.protectedPrefixCount,
      r.protectedSuffixCount,
      PORT_NEAR_DEG
    ) > MAX_LAND_RUN_SAMPLES;
  if (!crosses(route)) return route;
  // The default box (0.25 degrees round the ports) is too tight to go round an
  // island such as Basse-Terre; widen it before giving up.
  for (const pad of LAND_GUARD_PAD_CELLS) {
    const local = localFine(dep, arr, pad);
    if (local !== null && !crosses(local.route)) return local.route;
  }
  logger.warn(
    { operation: "schematic_router_land_crossing", method: route.method },
    "short sea route crosses land and no water path was found; marked as a direct line"
  );
  return { ...route, routed: false, method: "direct" };
}
