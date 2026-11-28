import { describe, expect, it, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { Lodging } from "../../../../types/lodging";
import type { Place } from "../../../../types/place";
import type { TourSummary } from "../../../../lib/api/tourIndex";
import type { TimeWindow } from "../../../../lib/timeWindow";
import { undatedHiddenRows, useWindowedMapData } from "../allTabTimeWindow";
import { useGlobeTimeWindow } from "../../../../hooks/useGlobeTimeWindow";
import { useTimeSliderStore } from "../../../../store/timeSliderStore";

const W1998: TimeWindow = { from: Date.UTC(1998, 0, 1), to: Date.UTC(1998, 11, 31, 23, 59, 59) };

const lodging = (id: string, stays: [string | null, string | null][]): Lodging =>
  ({
    id,
    stays: stays.map(([checkIn, checkOut]) => ({ checkIn, checkOut })),
  }) as unknown as Lodging;
const place = (id: string, visitedAt: (string | null)[]): Place =>
  ({
    id,
    visits: visitedAt.map((v) => ({ visitedAt: v, status: "visited" })),
  }) as unknown as Place;
const tour = (id: string, startDate: string | null, endDate: string | null): TourSummary =>
  ({ id, kind: "roadtrip", startDate, endDate }) as unknown as TourSummary;

describe("the globe time window narrows every dated layer", () => {
  const lodgings = [
    lodging("old", [["1998-07-01", "1998-07-05"]]),
    lodging("new", [["2024-07-01", "2024-07-05"]]),
    lodging("nodate", [[null, null]]),
  ];
  const places = [
    place("old", ["1998-05-05T12:00:00Z"]),
    place("new", ["2023-05-05T12:00:00Z"]),
    place("nodate", [null]),
  ];
  const tours = [
    tour("old", "1998-08-01", "1998-08-20"),
    tour("overlap", "1997-12-20", "1998-01-04"),
    tour("new", "2022-08-01", "2022-08-20"),
    tour("nodate", null, null),
  ];
  const geometries = tours.map((t) => ({ routeId: t.id }));

  it("a 1998 window shows only 1998 places, roadtrips and lodging (and counts the undated)", () => {
    const { result } = renderHook(() =>
      useWindowedMapData(W1998, lodgings, places, tours, geometries)
    );
    expect(result.current.lodgings.map((l) => l.id)).toEqual(["old"]);
    expect(result.current.places.map((p) => p.id)).toEqual(["old"]);
    expect(result.current.tours.map((t) => t.id)).toEqual(["old", "overlap"]);
    expect(result.current.geometries.map((g) => g.routeId)).toEqual(["old", "overlap"]);
    expect(result.current.undated).toBe(3);
  });

  it("shows everything and counts nothing when the slider is off", () => {
    const { result } = renderHook(() =>
      useWindowedMapData(null, lodgings, places, tours, geometries)
    );
    expect(result.current.lodgings).toHaveLength(3);
    expect(result.current.places).toHaveLength(3);
    expect(result.current.tours).toHaveLength(4);
    expect(result.current.undated).toBe(0);
  });
});

describe("the undated legend line", () => {
  const row = vi.fn((_bg: string, label: string, key: string) => ({ key, label }) as never);
  it("names the count only when something is hidden", () => {
    const t = (k: string, o?: Record<string, unknown>) => `${k}:${o?.count}`;
    expect(undatedHiddenRows(0, t, row)).toEqual([]);
    expect(undatedHiddenRows(4, t, row)).toHaveLength(1);
    expect(row).toHaveBeenLastCalledWith(
      "transparent",
      "dashboard:legend.undatedHidden:4",
      "undated-hidden"
    );
  });
});

describe("useGlobeTimeWindow", () => {
  it("is null while off or off the globe, [start,end] in filter mode, up-to-cursor when live", () => {
    const s = useTimeSliderStore;
    act(() => s.getState().reset());
    const off = renderHook(() => useGlobeTimeWindow(true));
    expect(off.result.current).toBeNull();
    act(() => {
      s.setState({
        mode: "filter",
        filterStart: new Date(Date.UTC(2005, 0, 1)),
        filterEnd: new Date(Date.UTC(2005, 11, 31)),
      });
    });
    expect(renderHook(() => useGlobeTimeWindow(true)).result.current).toEqual({
      from: Date.UTC(2005, 0, 1),
      to: Date.UTC(2005, 11, 31),
    });
    expect(renderHook(() => useGlobeTimeWindow(false)).result.current).toBeNull();
    act(() => s.setState({ mode: "live", currentDate: new Date(Date.UTC(2005, 5, 1)) }));
    expect(renderHook(() => useGlobeTimeWindow(true)).result.current).toEqual({
      from: Number.NEGATIVE_INFINITY,
      to: Date.UTC(2005, 5, 1),
    });
    act(() => s.getState().reset());
  });
});
