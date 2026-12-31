import type { CruiseRouteFeature } from "../../lib/api/cruise";

// Recordings, manual lines and rivers also carry routed=false. Only a
// fallback chord should be dashed and have no sailing arrows.
export function isCruiseChord({ properties }: CruiseRouteFeature): boolean {
  return properties.geometrySource === "chord" || properties.method === "direct";
}
