jest.mock("../../../../db", () => ({ prisma: { $transaction: jest.fn() } }));
jest.mock("../zoneCells", () => ({ zoneRasterState: jest.fn().mockResolvedValue("ready") }));
import { prisma } from "../../../../db";
import { exploredAnswer, exploredLevel, EXPLORED_MAX_CELLS } from "../privacy";
import { tileOf } from "../cells";

const box = { west: 13.4, south: 52.5, east: 13.41, north: 52.51 };
const world = { west: -180, south: -85, east: 180, north: 85 };

describe("fine explored answers without a database", () => {
  it.each([
    [undefined, 14],
    [10, 14],
    [14.99, 14],
    [15, 17],
    [18, 17],
  ])("chooses level at zoom %s", (zoom, level) => expect(exploredLevel(box, zoom)).toBe(level));
  it("falls back for a large bbox, including one crossing the date line", () => {
    expect(exploredLevel(world, 17)).toBe(14);
    expect(exploredLevel({ ...world, west: 170, east: -170 }, 17)).toBe(14);
  });
  it("keeps fine children in their coarse parent", () => {
    const fine = tileOf(52.505, 13.405, 17);
    expect({ x: Math.floor(fine.x / 8), y: Math.floor(fine.y / 8) }).toEqual(
      tileOf(52.505, 13.405)
    );
  });
  function reader(results: unknown[]) {
    const query = jest.fn();
    for (const result of results) query.mockResolvedValueOnce(result);
    const tx = {
      $queryRaw: query,
      travTrackDerivationState: {
        findUnique: jest.fn().mockResolvedValue({ zoneCellsOverflow: false }),
      },
    };
    jest
      .mocked(prisma.$transaction)
      .mockImplementation(
        async (run: unknown) => (run as (db: unknown) => Promise<unknown>)(tx) as never
      );
    return query;
  }
  it("excludes fine detail in current and former privacy-zone parents in the query", async () => {
    const query = reader([[], []]);
    expect(await exploredAnswer("owner", box, { zoom: 17 })).toEqual({ cells: [], cellZoom: 17 });
    const sql = query.mock.calls[1][0].join("?");
    expect(sql).toContain("NOT EXISTS");
    expect(sql).toContain("travtrack_zone_cells");
    expect(sql).toContain("z.user_id = e.user_id");
    expect(sql).toContain("z.x = e.x / 8 AND z.y = e.y / 8");
    expect(query.mock.calls[1]).toContain("owner");
  });
  it("defensively falls back if the fine read exceeds the response cap", async () => {
    reader([
      [],
      Array.from({ length: EXPLORED_MAX_CELLS + 1 }, (_, x) => ({ x, y: 1 })),
      [{ x: 1, y: 2 }],
    ]);
    expect(await exploredAnswer("owner", box, { zoom: 17 })).toEqual({
      cells: [{ x: 1, y: 2 }],
      cellZoom: 14,
    });
  });
  it("returns the aggregate size at low zoom", async () => {
    reader([[], [{ x: 0, y: 0 }]]);
    expect(await exploredAnswer("owner", world, { zoom: 1 })).toEqual({
      cells: [{ x: 0, y: 0 }],
      cellZoom: 14,
      cellSize: 128,
    });
  });
});
