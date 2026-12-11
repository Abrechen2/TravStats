import type { Feature, Geometry, Position } from "geojson";

/**
 * Cut country polygons at the date line. A ring that runs from 179° to -179°
 * is drawn by a flat map as an edge across the whole world — Chukotka put a
 * wedge through Canada on the passport map. Each side becomes its own polygon.
 */

const EPSILON = 1e-9;

/** Longitudes made continuous, so a ring may run past ±180. */
function unwrap(ring: Position[]): Position[] {
  let offset = 0;
  return ring.map(([lon, lat], i) => {
    const step = i === 0 ? 0 : lon - ring[i - 1][0];
    if (step > 180) offset -= 360;
    if (step < -180) offset += 360;
    return [lon + offset, lat];
  });
}

/** The part of an open ring on one side of a meridian (Sutherland–Hodgman). */
function clip(points: Position[], edge: number, keep: 1 | -1): Position[] {
  const inside = (p: Position): boolean => (p[0] - edge) * keep >= 0;
  return points.flatMap((p, i) => {
    const prev = points[(i + points.length - 1) % points.length];
    if (inside(p) === inside(prev)) return inside(p) ? [p] : [];
    const share = (edge - prev[0]) / (p[0] - prev[0]);
    const cut = [edge, prev[1] + share * (p[1] - prev[1])];
    return inside(p) ? [cut, p] : [cut];
  });
}

/** The ring's piece inside the world copy `turn`, moved back into -180…180. */
function piece(ring: Position[], turn: number): Position[] | null {
  const centre = turn * 360;
  const open = clip(clip(ring.slice(0, -1), centre - 180, 1), centre + 180, -1);
  const width = open.map((p) => p[0]);
  if (open.length < 3 || Math.max(...width) - Math.min(...width) < EPSILON) return null;
  const moved = open.map(([lon, lat]) => [lon - centre, lat]);
  return [...moved, moved[0]];
}

const jumps = (ring: Position[]): boolean =>
  ring.some((p, i) => i > 0 && Math.abs(p[0] - ring[i - 1][0]) > 180);

function splitPolygon(polygon: Position[][]): Position[][][] {
  if (!polygon.some(jumps)) return [polygon];
  const rings = polygon.map(unwrap);
  // A ring around a pole (Antarctica) does not close once unwrapped: leave it.
  if (rings.some((r) => Math.abs(r[0][0] - r[r.length - 1][0]) > EPSILON)) return [polygon];
  return [-1, 0, 1].flatMap((turn) => {
    const [outer, ...holes] = rings.map((r) => piece(r, turn));
    return outer ? [[outer, ...holes.filter((h): h is Position[] => h !== null)]] : [];
  });
}

export function splitAtDateLine(feature: Feature<Geometry>): Feature<Geometry> {
  const g = feature.geometry;
  if (g?.type !== "Polygon" && g?.type !== "MultiPolygon") return feature;
  const polygons = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
  if (!polygons.some((p) => p.some(jumps))) return feature;
  return {
    ...feature,
    geometry: { type: "MultiPolygon", coordinates: polygons.flatMap(splitPolygon) },
  };
}
