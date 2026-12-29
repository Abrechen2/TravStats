import { seaPassage } from "../schematicCoast";
import { MASK_BYTES, setBit, cellIndex, latToRow, lonToCol } from "../../shared/geo/landMaskGrid";
import { getCountryResolver } from "../geo/countryFromCoordinates";
import { computeSchematicRoute } from "../schematicRouter";
import { haversineKm } from "../../shared/geo/haversine";

describe("coast crossings after composition (forgejo#463)", () => {
  it.each([
    ["Puerto Plata to Santo Domingo", 19.7833, -70.6833, 18.4861, -69.9312],
    ["Pointe-a-Pitre to Roseau", 16.24, -61.5333, 15.3, -61.3833],
    ["Toulon to Mgarr", 43.1167, 5.9333, 36.0258, 14.3],
    ["Santorini to Mykonos", 36.42, 25.43, 37.45, 25.33],
    ["Corfu to Naxos", 39.6242, 19.9217, 37.1056, 25.3756],
    ["Santorini to Paros", 36.42, 25.43, 37.0856, 25.15],

    ["Ponta Delgada to Vila Franca", 37.7411, -25.6711, 37.7167, -25.4333],
    ["La Romana to Bridgetown", 18.4275, -68.9728, 13.1, -59.62],
  ] as const)(
    "%s stays offshore even between grid samples",
    async (_label, lat, lon, lat2, lon2) => {
      const dep = { lat, lon },
        arr = { lat: lat2, lon: lon2 };
      const coast = await getCountryResolver();
      const r = await computeSchematicRoute(dep, arr);
      expect(r.routed).toBe(true);
      const hits = [];
      for (let i = 1; i < r.waypoints.length; i++) {
        const [x, y] = r.waypoints[i - 1],
          [u, v] = r.waypoints[i];
        const n = Math.ceil(Math.hypot(u - x, v - y) * 1000);
        for (let j = 1; j < n; j++) {
          const point = { lon: x + ((u - x) * j) / n, lat: y + ((v - y) * j) / n };
          if (
            coast.countryAt(point.lat, point.lon) &&
            Math.min(haversineKm(point, dep), haversineKm(point, arr)) > 4
          )
            hits.push(point);
        }
      }
      expect(hits.slice(0, 1)).toEqual([]);
    },
    30000
  );
  // Riga and Kona are respectively about 14 and 6 km from mapped water.
  it.each([
    [56.15, 10.2167, 56.95, 24.1],
    [20.8783, -156.6825, 19.7242, -155.9947],
    [45, 3, 40, 1],
  ])("rejects a leg with an inland endpoint (%s, %s)", async (lat, lon, y, x) => {
    const r = await computeSchematicRoute({ lat, lon }, { lat: y, lon: x });
    expect(r).toMatchObject({
      routed: false,
      method: "direct",
      waypoints: [
        [lon, lat],
        [x, y],
      ],
      protectedPrefixCount: 0,
      protectedSuffixCount: 0,
    });
  });
});

it("checks both sides of the antimeridian without tracing the long way around", async () => {
  const fine = new Uint8Array(MASK_BYTES);
  const a: [number, number] = [179.5, 0],
    b: [number, number] = [-179.5, 0];
  const clear = await seaPassage(fine, a, b);
  expect(clear(a, b)).toBe(true);
  for (const lon of [179.81, -179.81]) {
    const cell = cellIndex(latToRow(0), lonToCol(lon));
    setBit(fine, cell, 1);
    expect(clear(a, b)).toBe(false);
    expect(clear(b, a)).toBe(false);
    setBit(fine, cell, 0);
  }
});

it("rejects the Paros to Ios shortcut which grazes land in Web Mercator", async () => {
  const paros: [number, number] = [25.15, 37.0856],
    ios: [number, number] = [25.2833, 36.7333];
  const clear = await seaPassage(new Uint8Array(MASK_BYTES), paros, ios);
  expect(clear([25.0875, 37.0375], ios)).toBe(false);
  const route = await computeSchematicRoute(
    { lon: paros[0], lat: paros[1] },
    { lon: ios[0], lat: ios[1] }
  );
  expect(route.routed).toBe(true);
});
