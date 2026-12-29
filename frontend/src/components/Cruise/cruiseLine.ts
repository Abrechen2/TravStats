import type { CruiseRouteFeature } from "../../lib/api/cruise";

// Recordings, manual lines and rivers also carry routed=false. Only a
// fallback chord is an estimate without a map line.
export function isCruiseChord({ properties }: CruiseRouteFeature): boolean {
  return properties.geometrySource === "chord" || properties.method === "direct";
}
