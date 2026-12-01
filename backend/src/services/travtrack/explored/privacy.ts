/**
 * What the explored map shows (TravTrack plan L1, review focus 26) — one
 * output format and one privacy model:
 *
 *   - Privacy is decided at zoom 14 (`cells.ts`), never a time or point.
 *     Oversized answers aggregate only after this decision.
 *   - Privacy zones are shown as explored ground, never as a hole and never
 *     as a shape of their own. No point is stored inside a zone, so its cells
 *     would read as unexplored and its outline would show as a hole. Filling
 *     the whole circle once anything touched it drew the circle's footprint
 *     instead (Codex review of a3353f2a7). So a zone cell is decided by its
 *     SURROUNDINGS (`fillComponent`): drawn when three of its four directions
 *     reach explored ground, closed to a fixed point. A zone inside explored
 *     ground fills in, one at the edge of explored ground follows that edge,
 *     one beside a road or nobody's ground draws nothing. The legend says so
 *     ("Privatzonen werden als erkundet gezeigt").
 *
 * The circles are the zones in force AND every former zone's circle:
 * points inside one were deleted when it was made, so its old hole would
 * outline it just the same. They are rasterised once per zone change into
 * `travtrack_zone_cells` (`zoneCells.ts`); a request reads the zones touching
 * its box and decides each WHOLE, never the part inside the box, so panning
 * or a smaller box cannot change what a cell shows.
 */
import { prisma, type DbTransaction } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import type { ZoneCircle } from "../classify";
import { Prisma } from "../../../prisma";
import {
  bboxRanges,
  EXPLORED_FINE_ZOOM,
  cellKey,
  inRanges,
  sortCells,
  TILES,
  type Bbox,
  type Cell,
  type TileRange,
} from "./cells";
import { zoneRasterState } from "./zoneCells";
import { circleCells, fillComponent, zoneComponents } from "./zoneRaster";

/** The most cells one answer carries; larger views use aligned parent cells. */
export const EXPLORED_MAX_CELLS = 50_000;

export { circleCells } from "./zoneRaster";

/** Each component's drawn cells. */
function filledZoneCells(circles: readonly ZoneCircle[], explored: ReadonlySet<string>): Cell[] {
  const cells = circles.flatMap(circleCells);
  return zoneComponents(cells).flatMap((component) => fillComponent(component, explored));
}

/**
 * The cells to draw in `bbox`: the explored ones and the zone cells the rule
 * fills. `explored` must hold every explored cell in the box and every one in
 * or beside a circle's cells.
 */
export function exploredView({
  explored,
  circles,
  bbox,
}: {
  explored: readonly Cell[];
  circles: readonly ZoneCircle[];
  bbox: Bbox;
}): Cell[] {
  const ranges = bboxRanges(bbox);
  const exploredKeys = new Set(explored.map(cellKey));
  const out = new Map<string, Cell>();
  for (const c of explored) if (inRanges(c, ranges)) out.set(cellKey(c), { x: c.x, y: c.y });
  for (const c of filledZoneCells(circles, exploredKeys)) {
    if (inRanges(c, ranges)) out.set(cellKey(c), { x: c.x, y: c.y });
  }
  return sortCells(out.values());
}

const rangesSql = (ranges: readonly TileRange[]) =>
  Prisma.join(
    ranges.map(
      (r) => Prisma.sql`(x BETWEEN ${r.xMin} AND ${r.xMax} AND y BETWEEN ${r.yMin} AND ${r.yMax})`
    ),
    " OR "
  );

type Reader = Pick<DbTransaction, "$queryRaw" | "travTrackDerivationState">;

const unavailable = () =>
  new AppError(
    "The explored map is not available for privacy zones this large",
    409,
    "TRAVTRACK_EXPLORED_UNAVAILABLE"
  );

const preparing = () =>
  new AppError("The explored map is being prepared", 409, "TRAVTRACK_EXPLORED_PREPARING");

/**
 * The zones touching the box, each decided WHOLE: all of its cells and the
 * explored state of each and of its neighbours, never cut to the box. So a
 * box that ends inside a zone answers for it what the whole map answers.
 */
async function filledZonesIn(
  db: Reader,
  userId: string,
  ranges: readonly TileRange[]
): Promise<Cell[]> {
  const components = await db.$queryRaw<{ component: number }[]>`
    SELECT DISTINCT component FROM travtrack_zone_cells
     WHERE user_id = ${userId} AND (${rangesSql(ranges)})`;
  if (components.length === 0) return [];
  const ids = components.map((c) => c.component);
  const cells = await db.$queryRaw<(Cell & { component: number })[]>`
    SELECT x, y, component FROM travtrack_zone_cells
     WHERE user_id = ${userId} AND component = ANY(${ids}::int[])`;
  // Each zone cell and its eight neighbours (columns wrap at the date line).
  const near = await db.$queryRaw<Cell[]>`
    SELECT DISTINCT e.x, e.y FROM travtrack_zone_cells z
      JOIN travtrack_explored_cells e
        ON e.user_id = z.user_id AND e.y BETWEEN z.y - 1 AND z.y + 1
       AND (e.x BETWEEN z.x - 1 AND z.x + 1
            OR (z.x = 0 AND e.x = ${TILES - 1}) OR (z.x = ${TILES - 1} AND e.x = 0))
     WHERE z.user_id = ${userId} AND z.component = ANY(${ids}::int[])`;
  const explored = new Set(near.map(cellKey));
  const byComponent = new Map<number, Cell[]>();
  for (const c of cells) {
    const list = byComponent.get(c.component) ?? [];
    list.push({ x: c.x, y: c.y });
    byComponent.set(c.component, list);
  }
  return [...byComponent.values()].flatMap((component) => fillComponent(component, explored));
}

export type ExploredAnswerOptions = {
  zoom?: number;
  /** Test seam: runs between the snapshot's first read and the rest of them. */
  betweenReads?: () => Promise<void>;
};

/** Bound by viewport area, including synthetic privacy fill, before reading fine cells. */
export function exploredLevel(bbox: Bbox, zoom?: number): 14 | 17 {
  const area = bboxRanges(bbox, EXPLORED_FINE_ZOOM).reduce(
    (sum, r) => sum + (r.xMax - r.xMin + 1) * (r.yMax - r.yMin + 1),
    0
  );
  return zoom !== undefined && zoom >= 15 && area <= EXPLORED_MAX_CELLS ? 17 : 14;
}

/**
 * `GET /travtrack/explored`: this account's cells in `bbox`, zone rule
 * applied. Reads only the account's own rows, in a bounded number of bounded
 * queries — the raster state, the box's cells, the zones touching the box —
 * all in ONE repeatable-read snapshot (Codex re-review): a zone write
 * committing between them can neither split a component's fill nor slip an
 * overflow past the refusal. Read-only, so it never waits on a zone write.
 */
export async function exploredAnswer(
  userId: string,
  bbox: Bbox,
  opts: ExploredAnswerOptions = {}
): Promise<{ cells: Cell[]; cellSize?: number; cellZoom: number }> {
  const ranges = bboxRanges(bbox);
  return prisma.$transaction(
    async (tx) => {
      const state = await tx.travTrackDerivationState.findUnique({
        where: { userId },
        select: { zoneCellsOverflow: true },
      });
      await opts.betweenReads?.();
      // Never built: the background build is under way. Nothing is
      // rasterised here, and nothing is answered in part.
      if ((await zoneRasterState(tx, userId)) === "preparing") throw preparing();
      // Fail closed for the whole view: a raster too large to hold is never
      // answered in part, since any part could outline a zone.
      if (state?.zoneCellsOverflow) throw unavailable();
      // Decide privacy at the stored resolution before aggregating. Coarsening
      // must never change which private cells are admitted to the answer.
      const zones = (await filledZonesIn(tx, userId, ranges)).filter((c) => inRanges(c, ranges));
      if (exploredLevel(bbox, opts.zoom) === 17) {
        const fineRanges = bboxRanges(bbox, 17);
        // Hide all fine detail in current AND former zone parents. Reuse the
        // established coarse privacy fill, so switching levels cannot expose
        // private point detail or carve a new hole inside a zone parent.
        const fine = await tx.$queryRaw<Cell[]>`
          SELECT DISTINCT x, y FROM travtrack_explored_fine_cells e
           WHERE user_id = ${userId} AND (${rangesSql(fineRanges)})
             AND NOT EXISTS (SELECT 1 FROM travtrack_zone_cells z
               WHERE z.user_id = e.user_id AND z.x = e.x / 8 AND z.y = e.y / 8)
           LIMIT ${EXPLORED_MAX_CELLS + 1}`;
        const out = new Map(fine.map((c) => [cellKey(c), c]));
        for (const parent of zones) {
          for (let dx = 0; dx < 8; dx++)
            for (let dy = 0; dy < 8; dy++) {
              const c = { x: parent.x * 8 + dx, y: parent.y * 8 + dy };
              if (inRanges(c, fineRanges)) out.set(cellKey(c), c);
            }
        }
        if (out.size <= EXPLORED_MAX_CELLS) return { cells: sortCells(out.values()), cellZoom: 17 };
      }
      const initialSize =
        opts.zoom === undefined ? 1 : 2 ** Math.max(0, Math.min(7, 10 - Math.floor(opts.zoom)));
      for (let cellSize = initialSize; cellSize <= 128; cellSize *= 2) {
        const inBox = await tx.$queryRaw<Cell[]>`
          SELECT DISTINCT (x / ${cellSize}::int) * ${cellSize}::int AS x,
                          (y / ${cellSize}::int) * ${cellSize}::int AS y
            FROM travtrack_explored_cells
           WHERE user_id = ${userId} AND (${rangesSql(ranges)})
           LIMIT ${EXPLORED_MAX_CELLS + 1}`;
        if (inBox.length > EXPLORED_MAX_CELLS) continue;
        const out = new Map<string, Cell>();
        for (const c of inBox) out.set(cellKey(c), c);
        for (const c of zones) {
          const parent = {
            x: Math.floor(c.x / cellSize) * cellSize,
            y: Math.floor(c.y / cellSize) * cellSize,
          };
          out.set(cellKey(parent), parent);
        }
        if (out.size <= EXPLORED_MAX_CELLS) {
          return {
            cells: sortCells(out.values()),
            cellZoom: 14,
            ...(cellSize > 1 ? { cellSize } : {}),
          };
        }
      }
      // At size 128 the entire world has only 16,384 cells.
      throw new Error("Explored aggregation exceeded the world grid");
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
  );
}
