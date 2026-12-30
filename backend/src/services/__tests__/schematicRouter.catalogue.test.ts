import { readFileSync } from "fs";
import path from "path";
import { parse } from "csv-parse/sync";
import { computeSchematicRoute } from "../schematicRouter";

// All these pairs produced multi-point routes on 18ac5e22d, before the
// coastline check. Use the first seed row per UN/LOCODE, as on a fresh DB
// (Hamburg also has a later river entry). London has three Thames terminals.
const ports = parse(readFileSync(path.resolve(__dirname, "../../seedData/ports.csv")), {
  columns: true,
  skip_empty_lines: true,
  trim: true,
}) as Record<string, string>[];

function port(code: string) {
  const row = ports.find((p) => p.unlocode === code);
  if (!row) throw new Error(`Missing catalogue port ${code}`);
  const { name, city, country, unlocode, lat, lon } = row;
  return { name, city, country, unlocode, lat: Number(lat), lon: Number(lon) };
}

it.each([
  ["DEHAM", "GBSOU"],
  ["DEHAM", "NOBGO"],
  ["DEHAM", "DEKEL"],
  ["NLAMS", "GBTIL"],
  ["NLAMS", "GBLGP"],
  ["NLAMS", "GBLTP"],
  ["NLRTM", "GBSOU"],
  ["HRDBV", "MEKOT"],
  ["USNYC", "CAQUE"],
  ["PACTB", "PAPTY"],
  ["AUSYD", "NZAKL"],
  ["SGSIN", "HKHKG"],
  ["AEDXB", "SGSIN"],
])("retains the sea route from %s to %s", async (from, to) => {
  const a = port(from),
    b = port(to);
  const route = await computeSchematicRoute(a, b);
  expect(route.routed).toBe(true);
  expect(route.method).not.toBe("direct");
  expect(route.waypoints.length).toBeGreaterThan(2);
  expect(route.waypoints[0]).toEqual([a.lon, a.lat]);
  expect(route.waypoints.at(-1)).toEqual([b.lon, b.lat]);
});

it("keeps the Hamburg to Southampton detour with small pin shifts and no approach metadata", async () => {
  const { lat, lon } = port("DEHAM");
  const dest = port("GBSOU");
  for (const delta of [0, 0.002]) {
    const route = await computeSchematicRoute(
      { lat: lat + delta, lon: lon - delta },
      { lat: dest.lat + delta, lon: dest.lon - delta }
    );
    expect(route.routed).toBe(true);
    expect(route.waypoints.some(([, y]) => y > 53.8)).toBe(true);
  }
});
