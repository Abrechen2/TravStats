import { describe, it, expect, vi } from "vitest";

vi.mock("../client", () => ({ api: { get: vi.fn() } }));
import { api } from "../client";
import { travTrackApi } from "../travtrack";

describe("travTrackApi.explored", () => {
  it("sends map zoom and normalizes fine coordinates and size", async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { cells: [[70401, 42985]], cellZoom: 17 } });
    expect(await travTrackApi.explored({ west: 13, south: 52, east: 14, north: 53 }, 15.5)).toEqual(
      [[70401 / 8, 42985 / 8, 1 / 8]]
    );
    expect(api.get).toHaveBeenLastCalledWith("/travtrack/explored", {
      params: { bbox: "13,52,14,53", zoom: 15.5 },
    });
  });
  it.each([undefined, 1, 128])(
    "preserves server cell size %s for both map consumers",
    async (cellSize) => {
      vi.mocked(api.get).mockResolvedValue({ data: { cells: [[8192, 8192]], cellSize } });
      const cells = await travTrackApi.explored({ west: -180, south: -85, east: 180, north: 85 });
      expect(cells).toEqual([[8192, 8192, cellSize ?? 1]]);
      expect(api.get).toHaveBeenLastCalledWith("/travtrack/explored", {
        params: { bbox: "-180,-85,180,85" },
      });
    }
  );
});
