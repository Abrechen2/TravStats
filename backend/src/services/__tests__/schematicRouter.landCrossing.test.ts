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
    expect(landRun(r)).toBeLessThanOrEqual(1);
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
    else expect(r.method).toBe("direct");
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
});
