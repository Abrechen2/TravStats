import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { TimeWindow } from "../../../../lib/timeWindow";

const journeys = [
  ["old", "1998-06-01T08:00:00Z", "1998-06-01T12:00:00Z"],
  ["new", "2024-06-01T08:00:00Z", "2024-06-01T12:00:00Z"],
  ["nodate", null, null],
].map(([id, departureTime, arrivalTime]) => ({
  id,
  departureTime,
  arrivalTime,
  depLat: 50,
  depLon: 8,
  arrLat: 48,
  arrLon: 11,
  depStationName: "A",
  arrStationName: "B",
  geometry: null,
}));

vi.mock("../../../../hooks/useDomainVisible", () => ({ useDomainVisible: () => true }));
vi.mock("../../../../hooks/useDashboardRail", () => ({ useDashboardRail: () => ({ journeys }) }));
vi.mock("../../../../hooks/useDomainColors", () => ({
  useDomainColors: () => ({ colorOf: () => "#336699" }),
}));

import { useRailOverlay } from "../railMapOverlay";

const W1998: TimeWindow = { from: Date.UTC(1998, 0, 1), to: Date.UTC(1998, 11, 31, 23, 59, 59) };

describe("rail on the globe follows the time window", () => {
  it("a 1998 window draws only the 1998 journey, counts the undated and keeps the histogram dates", () => {
    const { result } = renderHook(() => useRailOverlay(true, true, (k) => k, W1998));
    expect(result.current.stations.rides.map((r) => (r as unknown as { id: string }).id)).toEqual([
      "old",
    ]);
    expect(result.current.undated).toBe(1);
    expect(result.current.dates).toHaveLength(3);
  });

  it("draws all three with no window", () => {
    const { result } = renderHook(() => useRailOverlay(true, true, (k) => k));
    expect(result.current.stations.rides).toHaveLength(3);
    expect(result.current.undated).toBe(0);
  });
});
