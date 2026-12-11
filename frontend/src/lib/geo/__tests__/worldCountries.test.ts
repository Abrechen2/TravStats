import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Position } from "geojson";

import { loadWorldCountries } from "../worldCountries";

const raw = readFileSync(resolve(__dirname, "../../../../public/countries-110m.json"), "utf8");

describe("loadWorldCountries", () => {
  it("draws no edge across the whole map where a country crosses the date line", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(raw))
    );
    const { features } = await loadWorldCountries();
    const crossing: string[] = [];
    const russia: Position[] = [];
    for (const f of features) {
      const g = f.geometry;
      const polygons =
        g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : [];
      for (const ring of polygons.flat()) {
        if (f.properties?.name === "Russia") russia.push(...ring);
        ring.forEach((point, i) => {
          const [lon, lat] = point;
          // Antarctica closes along the pole, below anything a web map shows.
          if (i > 0 && Math.abs(lon - ring[i - 1][0]) > 180 && lat > -80)
            crossing.push(`${f.properties?.name} at ${lat.toFixed(0)}`);
        });
      }
    }
    expect(crossing).toEqual([]);
    // Chukotka is still there, on the far side of the line.
    expect(russia.some(([lon, lat]) => lon < -170 && lat > 60)).toBe(true);
    vi.unstubAllGlobals();
  });
});
