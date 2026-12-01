import { describe, it, expect, vi } from "vitest";

vi.mock("../client", () => ({ api: { get: vi.fn() } }));
import { api } from "../client";
import { travTrackApi } from "../travtrack";

describe("travTrackApi.explored", () => {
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
