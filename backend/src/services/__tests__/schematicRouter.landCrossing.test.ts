import { readFileSync } from "fs";
import path from "path";

import { routeFineLocal } from "../schematicLocalRoute";
import { routeMaxLandRun } from "../schematicPolyline";
import {
  clearSchematicRouteCache,
  computeSchematicRoute,
  loadCoarseMask,
  setCoarseMaskForTesting,
} from "../schematicRouter";

// Invented ids, real catalogue coordinates (src/seedData/ports.csv).
const POINTE_A_PITRE = { id: 1, lat: 16.24, lon: -61.5333 };
const ROSEAU = { id: 2, lat: 15.3, lon: -61.3833 };
const BASSETERRE = { id: 3, lat: 17.3, lon: -62.7333 };
const ST_JOHNS_ANTIGUA = { id: 4, lat: 17.1167, lon: -61.85 };
const GEIRANGER = { id: 5, lat: 62.1, lon: 7.2 };
const HELLESYLT = { id: 6, lat: 62.0867, lon: 6.8728 };

const fine = new Uint8Array(readFileSync(path.resolve(__dirname, "../../../data/land-mask.bin")));
const landRun = (r: Awaited<ReturnType<typeof computeSchematicRoute>>) =>
  routeMaxLandRun(fine, r.waypoints, r.protectedPrefixCount, r.protectedSuffixCount, 0.1);

describe("short sea legs never claim a route over land (companion#149)", () => {
  beforeAll(async () => {
    setCoarseMaskForTesting(null);
    await loadCoarseMask();
  });
  afterEach(() => clearSchematicRouteCache());
  afterAll(() => setCoarseMaskForTesting(null));

  it("does not draw Pointe-a-Pitre -> Roseau as a routed chord over Dominica", async () => {
    const r = await computeSchematicRoute(POINTE_A_PITRE, ROSEAU);
    expect(r.routed).toBe(true);
    expect(r.waypoints.length).toBeGreaterThan(2);
  });

  it("does not draw Basseterre -> St John's (Antigua) over land", async () => {
    const r = await computeSchematicRoute(BASSETERRE, ST_JOHNS_ANTIGUA);
    expect(landRun(r)).toBeLessThanOrEqual(1);
  });

  it("marks a leg direct, never routed, when no water path exists (Geiranger -> Hellesylt)", async () => {
    const r = await computeSchematicRoute(GEIRANGER, HELLESYLT);
    if (r.routed) expect(landRun(r)).toBeLessThanOrEqual(1);
    else {
      expect(r.method).toBe("direct");
      // The plain chord, not the detour that crossed land.
      expect(r.waypoints).toEqual([
        [GEIRANGER.lon, GEIRANGER.lat],
        [HELLESYLT.lon, HELLESYLT.lat],
      ]);
    }
  });

  it("checks legs of 150 km and more too (La Romana -> Bridgetown, 1163 km)", async () => {
    const r = await computeSchematicRoute(
      { id: 9, lat: 18.4275, lon: -68.9728 },
      { id: 10, lat: 13.1, lon: -59.62 }
    );
    // The full-resolution coast check lives in schematicRouter.coasts.
    // The lane itself can now be repaired, keeping its offshore section.
    expect(r.routed).toBe(true);
    expect(r.waypoints.length).toBeGreaterThan(2);
  });

  it("does not let the port exemption hide land on a 21 km leg (Ponta Delgada -> Vila Franca)", async () => {
    const r = await computeSchematicRoute(
      { id: 11, lat: 37.7411, lon: -25.6711 },
      { id: 12, lat: 37.7167, lon: -25.4333 }
    );
    expect(r.routed ? r.method : "direct").not.toBe("short_hop");
    expect(r.routed ? landRun(r) : 0).toBeLessThanOrEqual(1);
  });

  it("refuses an antimeridian pair instead of searching a 350 degree box (Fiji -> Samoa)", async () => {
    const fiji = { id: 7, lat: -17.7, lon: 178.4 };
    const samoa = { id: 8, lat: -13.8, lon: -172.0 };
    expect(routeFineLocal(fine, fiji, samoa)).toBeNull();
    const t0 = Date.now();
    const r = await computeSchematicRoute(fiji, samoa);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(r.waypoints[0]).toEqual([fiji.lon, fiji.lat]);
  });

  it("does not pass the inland Hamburg pin off as a checked sea route to Kiel", async () => {
    const r = await computeSchematicRoute(
      { id: 13, lat: 53.54, lon: 9.97 },
      { id: 14, lat: 54.32, lon: 10.1333 }
    );
    // The Elbe is missing from this stretch of the coastline. An old
    // comparison of land percentages let 140 km over land pass as routed.
    expect(r.method).toBe("direct");
    expect(r.routed).toBe(false);
    expect(r.waypoints).toEqual([
      [9.97, 53.54],
      [10.1333, 54.32],
    ]);
  });
});
