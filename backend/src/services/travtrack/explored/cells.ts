/** Web-Mercator grids shared by projection and bounded map reads. */
export const EXPLORED_ZOOM = 14;
export const EXPLORED_FINE_ZOOM = 17;
/** Tiles per axis at `EXPLORED_ZOOM`. */
export const TILES = 2 ** EXPLORED_ZOOM;
/** Web-Mercator's latitude limit: the grid ends here. */
export const MAX_LAT = 85.0511287798066;

export type Cell = { x: number; y: number };
export type Bbox = { west: number; south: number; east: number; north: number };
/** An inclusive rectangle of tiles. */
export type TileRange = { xMin: number; xMax: number; yMin: number; yMax: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const clampTile = (v: number, tiles: number) => clamp(Math.floor(v), 0, tiles - 1);

const tileX = (lon: number, tiles: number) => clampTile(((lon + 180) / 360) * tiles, tiles);
function tileY(lat: number, tiles: number): number {
  const r = (clamp(lat, -MAX_LAT, MAX_LAT) * Math.PI) / 180;
  return clampTile(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * tiles, tiles);
}

const lonOf = (x: number) => (x / TILES) * 360 - 180;
const latOf = (y: number) => {
  const n = Math.PI - (2 * Math.PI * y) / TILES;
  return (Math.atan(Math.sinh(n)) * 180) / Math.PI;
};

/** The tile a position falls in. */
export const tileOf = (lat: number, lon: number, zoom = EXPLORED_ZOOM): Cell => ({
  x: tileX(lon, 2 ** zoom),
  y: tileY(lat, 2 ** zoom),
});

/** The tile's edges in degrees; west and south inclusive. */
export const tileBounds = ({ x, y }: Cell): Bbox => ({
  west: lonOf(x),
  east: lonOf(x + 1),
  north: latOf(y),
  south: latOf(y + 1),
});

export const cellKey = ({ x, y }: Cell): string => `${x}/${y}`;

/** The distinct tiles of these positions, sorted by x, then y. */
export function cellsOfPoints(
  points: Iterable<{ lat: number; lon: number }>,
  zoom = EXPLORED_ZOOM
): Cell[] {
  const seen = new Map<string, Cell>();
  for (const p of points) {
    const cell = tileOf(p.lat, p.lon, zoom);
    seen.set(cellKey(cell), cell);
  }
  return sortCells(seen.values());
}

export function sortCells(cells: Iterable<Cell>): Cell[] {
  return [...cells].sort((a, b) => a.x - b.x || a.y - b.y);
}

/**
 * The tile ranges a box covers: one, or two when it crosses the antimeridian
 * (`west > east`).
 */
export function bboxRanges({ west, south, east, north }: Bbox, zoom = EXPLORED_ZOOM): TileRange[] {
  const tiles = 2 ** zoom;
  const yMin = tileY(north, tiles);
  const yMax = tileY(south, tiles);
  if (west <= east) return [{ xMin: tileX(west, tiles), xMax: tileX(east, tiles), yMin, yMax }];
  return [
    { xMin: tileX(west, tiles), xMax: tiles - 1, yMin, yMax },
    { xMin: 0, xMax: tileX(east, tiles), yMin, yMax },
  ];
}

export const inRanges = ({ x, y }: Cell, ranges: readonly TileRange[]): boolean =>
  ranges.some((r) => x >= r.xMin && x <= r.xMax && y >= r.yMin && y <= r.yMax);
