import type { Cruise } from "../../types";
import type { CruiseRouteFeatureCollection } from "../../lib/api/cruise";
import { effectivePortSequence } from "../Cruise/cruisePorts";

// Give layer tests explicit server features, including for two-point legs.
// Waiting for a geometry response must no longer fabricate those features.
export function geometryFor(...cruises: Cruise[]): Map<string, CruiseRouteFeatureCollection> {
  return new Map(
    cruises.map((cruise) => {
      const ports = effectivePortSequence(cruise);
      return [
        cruise.id,
        {
          type: "FeatureCollection",
          features: ports.slice(1).flatMap((b, i) => {
            const a = ports[i];
            return a.id === b.id
              ? []
              : [
                  {
                    type: "Feature",
                    geometry: {
                      type: "LineString",
                      coordinates: [
                        [a.lon, a.lat],
                        [b.lon, b.lat],
                      ],
                    },
                    properties: {
                      fromPortId: a.id,
                      toPortId: b.id,
                      routed: true,
                      geometrySource: "sea_route",
                    },
                  },
                ];
          }),
        },
      ];
    })
  );
}
