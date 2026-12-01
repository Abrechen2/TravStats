import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import type { JSX, ReactNode } from "react";

const api = vi.hoisted(() => ({ explored: vi.fn() }));
vi.mock("../../../lib/api/travtrack", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/api/travtrack")>()),
  travTrackApi: api,
}));
// The real German copy, so the test reads what the reader sees.
vi.mock("../../../hooks/useTranslation", async () => {
  const { germanUseTranslationNs } = await import("../../../__tests__/helpers/germanT");
  return { useTranslation: germanUseTranslationNs };
});
/** Every layer the map was handed, with the data of its source. */
const drawn = vi.hoisted(() => ({
  layers: [] as Array<{
    id: string;
    type: string;
    data: unknown;
    paint: Record<string, unknown>;
    minzoom?: number;
  }>,
}));
const sources = vi.hoisted(() => ({ tolerances: {} as Record<string, number | undefined> }));
const fogMap = vi.hoisted(() => ({ current: undefined as undefined | { getMap: () => unknown } }));
const mapHandlers = vi.hoisted(() => ({
  onLoad: null as null | ((e: unknown) => void),
  onMoveEnd: null as null | ((e: unknown) => void),
}));
vi.mock("react-map-gl/maplibre", () => {
  let sourceData: unknown = null;
  const MapStub = ({
    children,
    onLoad,
    onMoveEnd,
  }: {
    children?: ReactNode;
    onLoad?: (e: unknown) => void;
    onMoveEnd?: (e: unknown) => void;
  }): JSX.Element => {
    mapHandlers.onLoad = onLoad ?? null;
    mapHandlers.onMoveEnd = onMoveEnd ?? null;
    return <div data-testid="map-instance">{children}</div>;
  };
  const Source = ({
    id,
    data,
    children,
    tolerance,
  }: {
    id: string;
    data: unknown;
    children?: ReactNode;
    tolerance?: number;
  }) => {
    sources.tolerances[id] = tolerance;
    sourceData = data;
    return <>{children}</>;
  };
  const Layer = ({
    id,
    type,
    paint,
    minzoom,
  }: {
    id: string;
    type: string;
    paint: Record<string, unknown>;
    minzoom?: number;
  }) => {
    drawn.layers.push({ id, type, paint, minzoom, data: sourceData });
    return null;
  };
  return { default: MapStub, Source, Layer, useMap: () => fogMap };
});
vi.mock("../../../components/map/SharedMapOverlays", () => ({ SharedMapOverlays: () => null }));
vi.mock("../../../components/map/useBasemapStyle", () => ({ useBasemapStyle: () => "style.json" }));

import TrackExploredMap, { cellsGeoJson, viewBox } from "../TrackExploredMap";
import TrackFogLayer from "../map/TrackFogLayer";

/**
 * The explored map (TravTrack plan L1): the account's zoom-14 tiles as a
 * MapLibre fill over a fog layer — cells, never points — and a legend that
 * says privacy zones are drawn as explored.
 */

const fakeMap = (bounds: { w: number; s: number; e: number; n: number }) => ({
  target: {
    getBounds: () => ({
      getWest: () => bounds.w,
      getSouth: () => bounds.s,
      getEast: () => bounds.e,
      getNorth: () => bounds.n,
    }),
    fitBounds: vi.fn(),
    getZoom: () => 1,
  },
});

const lastCells = () => {
  const cells = drawn.layers.filter((l) => l.id === "track-explored-cells");
  return cells[cells.length - 1];
};

describe("TrackExploredMap", () => {
  it("draws normalized fine cells at their returned size", () => {
    const feature = cellsGeoJson([[8800.125, 5373.125, 0.125]], 17).features[0];
    const ring = (feature.geometry as GeoJSON.Polygon).coordinates[0];
    expect(ring[2][0] - ring[0][0]).toBeCloseTo(360 / 2 ** 17, 10);
  });
  beforeEach(() => {
    drawn.layers = [];
    fogMap.current = undefined;
    mapHandlers.onLoad = null;
    api.explored.mockReset();
  });

  it.each(["explored", "fog"])("debounces %s moveend and sends the current zoom", async (kind) => {
    vi.useFakeTimers();
    const map = {
      ...fakeMap({ w: 13, s: 52, e: 14, n: 53 }).target,
      getZoom: vi.fn().mockReturnValue(14),
      on: vi.fn(),
      off: vi.fn(),
    };
    api.explored.mockResolvedValue([]);
    fogMap.current = { getMap: () => map };
    const view = render(
      kind === "fog" ? <TrackFogLayer onStatus={vi.fn()} /> : <TrackExploredMap />
    );
    try {
      await act(async () => {
        if (kind === "explored") mapHandlers.onLoad?.({ target: map });
      });
      api.explored.mockClear();
      map.getZoom.mockReturnValue(16.5);
      const move =
        kind === "fog"
          ? map.on.mock.calls.find(([event]) => event === "moveend")![1]
          : mapHandlers.onMoveEnd!;
      act(() => {
        move({ target: map });
        move({ target: map });
      });
      expect(api.explored).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(api.explored).toHaveBeenCalledTimes(1);
      expect(api.explored).toHaveBeenCalledWith({ west: 13, south: 52, east: 14, north: 53 }, 16.5);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("draws the cells as filled tiles over a fog, never as points", async () => {
    api.explored.mockResolvedValue([
      [8802, 5373],
      [8866, 5373],
    ]);
    render(<TrackExploredMap />);
    await act(async () => mapHandlers.onLoad?.(fakeMap({ w: 13, s: 52, e: 14, n: 53 })));

    await waitFor(() =>
      expect(api.explored).toHaveBeenCalledWith({ west: 13, south: 52, east: 14, north: 53 }, 1)
    );
    await waitFor(() => {
      const cells = lastCells();
      expect((cells?.data as GeoJSON.FeatureCollection).features).toHaveLength(2);
    });
    const types = new Set(drawn.layers.map((l) => l.type));
    expect([...types].sort()).toEqual(["fill", "line"]);
    expect(drawn.layers.some((l) => l.id === "track-explored-fog")).toBe(true);
    const last = lastCells();
    for (const f of (last.data as GeoJSON.FeatureCollection).features) {
      expect(f.geometry.type).toBe("Polygon");
    }
  });

  it("keeps world-view cells unsimplified with a visible zoom-interpolated outline", async () => {
    api.explored.mockResolvedValue([[8802, 5373]]);
    render(<TrackExploredMap />);
    await act(async () => mapHandlers.onLoad?.(fakeMap({ w: -180, s: -85, e: 180, n: 85 })));
    expect((lastCells().data as GeoJSON.FeatureCollection).features).toHaveLength(1);
    expect(sources.tolerances["track-explored-cells-source"]).toBe(0);
    const outline = drawn.layers.find((l) => l.id === "track-explored-outline")!;
    expect(outline.minzoom ?? 0).toBe(0);
    expect(outline.paint["line-width"]).toEqual([
      "interpolate",
      ["linear"],
      ["zoom"],
      0,
      2,
      6,
      1.5,
      14,
      0.5,
    ]);
    expect(screen.getByTestId("track-explored-map")).toHaveClass(
      "w-full",
      "h-[calc(100dvh-14rem)]",
      "min-h-[28rem]"
    );
  });

  it("keeps the Track fog overlay visible at world zoom too", async () => {
    api.explored.mockResolvedValue([
      [8192, 8192],
      [8193, 8192],
    ]);
    const map = {
      ...fakeMap({ w: -180, s: -85, e: 180, n: 85 }).target,
      on: vi.fn(),
      off: vi.fn(),
    };
    fogMap.current = { getMap: () => map };
    const onStatus = vi.fn();
    render(<TrackFogLayer onStatus={onStatus} />);
    await waitFor(() => expect(onStatus).toHaveBeenLastCalledWith({ kind: "ready" }));
    expect(api.explored.mock.lastCall?.[1]).toBe(map.getZoom());
    const ground = drawn.layers.find((l) => l.id === "track-fog-ground-outline")!;
    expect(ground.type).toBe("line");
    expect(ground.minzoom ?? 0).toBe(0);
    expect(sources.tolerances["track-fog-ground-source"]).toBe(0);
    expect((ground.data as GeoJSON.FeatureCollection).features).toHaveLength(1);
  });

  it("says that privacy zones are shown as explored", () => {
    api.explored.mockResolvedValue([]);
    render(<TrackExploredMap />);
    expect(screen.getByText("Privatzonen werden als erkundet gezeigt.")).toBeTruthy();
  });

  it("asks to zoom in when the box holds too many cells", async () => {
    api.explored.mockRejectedValue({
      response: { status: 400, data: { code: "TRAVTRACK_EXPLORED_ZOOM_IN" } },
    });
    render(<TrackExploredMap />);
    await act(async () => mapHandlers.onLoad?.(fakeMap({ w: -180, s: -85, e: 180, n: 85 })));
    expect(await screen.findByRole("status")).toHaveTextContent(/näher heran/);
  });

  it("a map refused for too large privacy zones says so and draws no cell", async () => {
    api.explored.mockRejectedValue({
      response: { status: 409, data: { code: "TRAVTRACK_EXPLORED_UNAVAILABLE" } },
    });
    render(<TrackExploredMap />);
    await act(async () => mapHandlers.onLoad?.(fakeMap({ w: 13, s: 52, e: 14, n: 53 })));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Die Erkundet-Karte ist für so große Privatzonen nicht verfügbar."
    );
    const cells = lastCells();
    expect((cells?.data as GeoJSON.FeatureCollection).features).toHaveLength(0);
  });

  it("a map still being prepared says so and draws no cell", async () => {
    api.explored.mockRejectedValue({
      response: { status: 409, data: { code: "TRAVTRACK_EXPLORED_PREPARING" } },
    });
    render(<TrackExploredMap />);
    await act(async () => mapHandlers.onLoad?.(fakeMap({ w: 13, s: 52, e: 14, n: 53 })));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Die Erkundet-Karte wird gerade vorbereitet. Schau in ein paar Minuten wieder vorbei."
    );
    expect((lastCells()?.data as GeoJSON.FeatureCollection).features).toHaveLength(0);
  });

  it("shows a refusal as itself", async () => {
    api.explored.mockRejectedValue({
      response: { status: 403, data: { code: "TRAVTRACK_DISABLED" } },
    });
    render(<TrackExploredMap />);
    await act(async () => mapHandlers.onLoad?.(fakeMap({ w: 13, s: 52, e: 14, n: 53 })));
    expect(await screen.findByRole("alert")).toHaveTextContent(/ausgeschaltet/);
  });
});

describe("cellsGeoJson", () => {
  it("merges subpixel cells into visible parent polygons at every low zoom", () => {
    for (const zoom of [0, 1, 3, 5]) {
      const fc = cellsGeoJson(
        [
          [8192, 8192],
          [8193, 8192],
        ],
        zoom
      );
      expect(fc.features).toHaveLength(1);
      const ring = (fc.features[0].geometry as GeoJSON.Polygon).coordinates[0];
      const pixelWidth = ((ring[2][0] - ring[0][0]) / 360) * 512 * 2 ** zoom;
      expect(pixelWidth).toBeGreaterThanOrEqual(2);
    }
  });
  it("draws the full area of aggregated parent cells", () => {
    const fc = cellsGeoJson([[8192, 8192, 128]]);
    const ring = (fc.features[0].geometry as GeoJSON.Polygon).coordinates[0];
    expect(ring[0]).toEqual([0, 0]);
    expect(ring[2][0]).toBeCloseTo(360 / 128, 6);
    expect(ring[2][1]).toBeLessThan(-2);
  });
  it("is one square tile polygon per cell", () => {
    const fc = cellsGeoJson([[8192, 8191]]);
    expect(fc.features).toHaveLength(1);
    const ring = (fc.features[0].geometry as GeoJSON.Polygon).coordinates[0];
    expect(ring).toHaveLength(5);
    expect(ring[0][0]).toBeCloseTo(0, 6);
    expect(ring[0][1]).toBeGreaterThan(0);
    expect(ring[2][0]).toBeCloseTo(360 / 16384, 6);
  });
});

describe("viewBox", () => {
  it("is the map's bounds, wrapped into one world and clamped to the grid", () => {
    expect(viewBox({ west: 13, south: 52, east: 14, north: 53 })).toEqual({
      west: 13,
      south: 52,
      east: 14,
      north: 53,
    });
    expect(viewBox({ west: -200, south: -89, east: 200, north: 89 })).toEqual({
      west: -180,
      south: -85,
      east: 180,
      north: 85,
    });
    // Across the antimeridian: west past east.
    expect(viewBox({ west: 170, south: 0, east: 190, north: 10 })).toEqual({
      west: 170,
      south: 0,
      east: -170,
      north: 10,
    });
  });
});
