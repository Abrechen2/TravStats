import { haversineKm } from "../shared/geo/haversine";
import { getCountryBoundaryIndex, type CountryBoundaryIndex } from "./geo/countryBoundaries";
import { countryCodeAt } from "./geo/countryFromCoordinates";
import { isFineWater } from "./schematicPolyline";

export type Point = [number, number];
export type Passage = (a: Point, b: Point, waterStart?: boolean) => boolean;

export function km([lon, lat]: Point, [x, y]: Point): number {
  return haversineKm({ lon, lat }, { lon: x, lat: y });
}

// The raster locates open water cheaply, but both ends of a cell step can be
// wet while the edge cuts an island. Index edges of the existing 1:10m data
// once. Buckets contain offsets into the shared vertex array, not copies.
// Country outlines are rounded to 4 decimal places. Keep a margin of
// one last-place unit even for a near miss at the tip of an island.
const MARGIN = 0.0001;
const bin = (v: number) => Math.floor(v * 4);
const key = (x: number, y: number) => y * 1441 + x;

const RAD = Math.PI / 180;
const mercator = (lat: number) =>
  Math.asinh(Math.tan(Math.max(-89.9, Math.min(89.9, lat)) * RAD)) / RAD;
const latitude = (y: number) => Math.atan(Math.sinh(y * RAD)) / RAD;

class Coast {
  private readonly edges = new Map<number, number[]>();

  constructor(readonly index: CountryBoundaryIndex) {
    const { coords, ringStart } = index;
    for (let r = 1; r < ringStart.length; r++) {
      for (let i = ringStart[r - 1] * 2; i + 2 < ringStart[r] * 2; i += 2) {
        const x = bin(coords[i]),
          u = bin(coords[i + 2]),
          y = bin(coords[i + 1]),
          v = bin(coords[i + 3]);
        for (let row = Math.min(y, v); row <= Math.max(y, v); row++)
          for (let col = Math.min(x, u); col <= Math.max(x, u); col++) {
            const k = key(col, row);
            const bucket = this.edges.get(k);
            if (bucket) bucket.push(i);
            else this.edges.set(k, [i]);
          }
      }
    }
  }

  land([lon, lat]: Point): boolean {
    return countryCodeAt(this.index, lat, lon) !== null;
  }

  // A port pin can sit inland. Allow only the first exit or last entry,
  // never a second crossing inside a radius, nor a wholly inland chord.
  clear(a: Point, b: Point, exitKm: number, entryKm: number, fine: Uint8Array): boolean {
    const [x, y] = a,
      [u, v] = b;
    const dx = u - x,
      dy = v - y;
    if (Math.abs(dx) > 180) {
      const seam = dx < 0 ? 180 : -180;
      const lat = dx + 2 * seam === 0 ? y : y + (dy * (seam - x)) / (dx + 2 * seam);
      return (
        this.clear(a, [seam, lat], exitKm, 0, fine) && this.clear([-seam, lat], b, 0, entryKm, fine)
      );
    }
    // A straight line on the flat map bends in geographic coordinates.
    // Test both lines, including segments into the port (e.g. Paros–Ios).
    if (!this.offshore(a, b, exitKm, entryKm, false) || !this.offshore(a, b, exitKm, entryKm, true))
      return false;
    // The country index deliberately omits Antarctica and unattributed
    // territories. Away from a mapped shoreline retain the physical mask.
    const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 0.025);
    for (let j = 1; j <= steps; j++) {
      const t = (j - 0.5) / steps;
      const lon = x + t * dx,
        lat = y + t * dy;
      if (!isFineWater(fine, lat, lon) && !this.edges.has(key(bin(lon), bin(lat)))) return false;
    }
    return true;
  }
  private offshore(
    [x, y]: Point,
    [u, v]: Point,
    exitKm: number,
    entryKm: number,
    projected: boolean
  ): boolean {
    const y0 = projected ? mercator(y) : y;
    const dx = u - x,
      dy = (projected ? mercator(v) : v) - y0;
    const coords = this.index.coords;
    let exit = -1,
      entry = -1;
    const left = Math.min(x, u) - MARGIN,
      right = Math.max(x, u) + MARGIN;
    const bottom = Math.min(y, v) - MARGIN,
      top = Math.max(y, v) + MARGIN;
    const minX = bin(left),
      maxX = bin(right);
    const minY = bin(bottom),
      maxY = bin(top);
    for (let row = minY; row <= maxY; row++) {
      for (let col = minX; col <= maxX; col++) {
        const bucket = this.edges.get(key(col, row));
        if (!bucket) continue;
        for (const i of bucket) {
          if (
            (coords[i] < left && coords[i + 2] < left) ||
            (coords[i] > right && coords[i + 2] > right) ||
            (coords[i + 1] < bottom && coords[i + 3] < bottom) ||
            (coords[i + 1] > top && coords[i + 3] > top)
          )
            continue;
          const edgeY = projected ? mercator(coords[i + 1]) : coords[i + 1];
          const ex = coords[i + 2] - coords[i],
            ey = (projected ? mercator(coords[i + 3]) : coords[i + 3]) - edgeY;
          const det = dx * ey - dy * ex;
          const rx = coords[i] - x,
            ry = edgeY - y0;
          // Separating axes of the two segments, padded by the rounding
          // margin. No division at a tangent or parallel to the shore.
          const dt = rx * ey - ry * ex,
            ds = rx * dy - ry * dx;
          const min = Math.min(0, det),
            max = Math.max(0, det);
          const epsT = MARGIN * (Math.abs(ex) + Math.abs(ey)),
            epsS = MARGIN * (Math.abs(dx) + Math.abs(dy));
          if (dt < min - epsT || dt > max + epsT || ds < min - epsS || ds > max + epsS) continue;
          if (exitKm === 0 && entryKm === 0) return false;
          // Adjacent edges of the same quay can be within the margin of
          // an actual crossing. Count the intersected edge only.
          if (det === 0 || dt < min || dt > max || ds < min || ds > max) {
            // The port exception must not disable the margin offshore.
            const near = (pin: Point, limit: number) =>
              limit > 0 &&
              (km(pin, [coords[i], coords[i + 1]]) <= limit ||
                km(pin, [coords[i + 2], coords[i + 3]]) <= limit);
            if (!near([x, y], exitKm) && !near([u, v], entryKm)) return false;
            continue;
          }
          const t = dt / det;
          // An edge spanning two buckets is still a single crossing.
          if (exit === i || entry === i) continue;
          const yy = y0 + t * dy;
          const p: Point = [x + t * dx, projected ? latitude(yy) : yy];
          if (exitKm > 0 && exit === -1 && km([x, y], p) <= exitKm) exit = i;
          else if (entryKm > 0 && entry === -1 && km([u, v], p) <= entryKm) entry = i;
          else return false;
        }
      }
    }
    const exited = exit >= 0,
      entered = entry >= 0;
    return exited === Boolean(exitKm) && entered === Boolean(entryKm);
  }
}

let coast: Coast | undefined;

export async function seaPassage(fine: Uint8Array, dep: Point, arr: Point): Promise<Passage> {
  const index = await getCountryBoundaryIndex();
  const map = (coast ??= new Coast(index));
  const limit = Math.min(3.95, km(dep, arr) * 0.2);
  function allowance(p: Point) {
    if (!map.land(p)) return 0;
    return (p[0] === dep[0] && p[1] === dep[1]) || (p[0] === arr[0] && p[1] === arr[1])
      ? limit
      : -1;
  }
  return (a, b, waterStart) => {
    if (waterStart) return map.clear(a, b, 0, 0, fine);
    const start = allowance(a),
      end = allowance(b);
    return start >= 0 && end >= 0 && map.clear(a, b, start, end, fine);
  };
}
