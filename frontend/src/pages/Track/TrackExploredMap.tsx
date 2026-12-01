import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import MapGL, { Layer, Source } from "react-map-gl/maplibre";
import type { ExpressionSpecification, MapLibreEvent, Map as MapLibreMap } from "maplibre-gl";
import { SharedMapOverlays } from "../../components/map/SharedMapOverlays";
import { useBasemapStyle } from "../../components/map/useBasemapStyle";
import { token } from "../../components/ui/tokens";
import { useTranslation } from "../../hooks/useTranslation";
import { logger } from "../../lib/logger";
import {
  trackErrorKey,
  travTrackApi,
  type ExploredBox,
  type ExploredCell,
} from "../../lib/api/travtrack";
import { reuseMapsEnabled } from "../../lib/mapReuse";
import InlineError from "../../components/ui/InlineError";

/** Cell origins use the stored zoom-14 grid; large answers carry a larger side length. */
const ZOOM = 14;
const TILES = 2 ** ZOOM;
const MAX_LAT = 85;
/** The recording colour (`recordingLayers.ts`): explored ground is the history's own. */
const CELL_COLOR = "rgb(219, 39, 119)";
const FOG_COLOR = "rgb(15, 23, 42)";
const SETTLE_MS = 250;

/** Pixel widths preserve subpixel cells in world views without overwhelming close views. */
export const exploredLineWidth: ExpressionSpecification = [
  "interpolate",
  ["linear"],
  ["zoom"],
  0,
  2,
  6,
  1.5,
  14,
  0.5,
];

const lonOf = (x: number) => (x / TILES) * 360 - 180;
const latOf = (y: number) => {
  const n = Math.PI - (2 * Math.PI * y) / TILES;
  return (Math.atan(Math.sinh(n)) * 180) / Math.PI;
};

/** One square polygon per tile — the map draws ground, never a point. */
export function cellsGeoJson(cells: readonly ExploredCell[], zoom = 14): GeoJSON.FeatureCollection {
  // Keep polygons at least about two pixels wide, even in a world tile.
  // Otherwise tile-coordinate rounding can collapse them before lines render.
  const minimumSize = 2 ** Math.max(-3, 14 - Math.ceil(Math.max(0, zoom) + 8));
  const visible = new Map<string, ExploredCell>();
  for (const [x, y, size = 1] of cells) {
    const side = Math.max(size, minimumSize);
    const left = Math.floor(x / side) * side;
    const top = Math.floor(y / side) * side;
    visible.set(`${left}/${top}/${side}`, [left, top, side]);
  }
  return {
    type: "FeatureCollection",
    features: [...visible.values()].map(([x, y, size = 1]) => {
      const [w, e, n, s] = [lonOf(x), lonOf(x + size), latOf(y), latOf(y + size)];
      return {
        type: "Feature",
        properties: {},
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [w, n],
              [w, s],
              [e, s],
              [e, n],
              [w, n],
            ],
          ],
        },
      };
    }),
  };
}

/** The whole world under a veil; the explored tiles are drawn over it. */
const FOG: GeoJSON.FeatureCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [-180, -MAX_LAT],
            [180, -MAX_LAT],
            [180, MAX_LAT],
            [-180, MAX_LAT],
            [-180, -MAX_LAT],
          ],
        ],
      },
    },
  ],
};

const wrap = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;
const clampLat = (lat: number) => Math.min(MAX_LAT, Math.max(-MAX_LAT, lat));

/**
 * The map's bounds as the box the server reads: a view wider than the world
 * is the world; otherwise both edges are wrapped into one world, so a view
 * across the antimeridian becomes west > east.
 */
export function viewBox(b: ExploredBox): ExploredBox {
  const [south, north] = [clampLat(b.south), clampLat(b.north)];
  if (b.east - b.west >= 360) return { west: -180, south, east: 180, north };
  const west = b.west === 180 ? 180 : wrap(b.west);
  const east = b.east === 180 ? 180 : wrap(b.east);
  return { west, south, east, north };
}

/** The tiles' extent, for the first view. */
function cellsExtent(cells: readonly ExploredCell[]): [[number, number], [number, number]] {
  const xs = cells.map((c) => c[0]);
  const ys = cells.map((c) => c[1]);
  return [
    [lonOf(Math.min(...xs)), latOf(Math.max(...cells.map((c) => c[1] + (c[2] ?? 1))))],
    [lonOf(Math.max(...cells.map((c) => c[0] + (c[2] ?? 1)))), latOf(Math.min(...ys))],
  ];
}

type Status =
  { kind: "idle" } | { kind: "zoomIn" } | { kind: "preparing" } | { kind: "failed"; key: string };

const boundsOf = (map: MapLibreMap): ExploredBox => {
  const b = map.getBounds();
  return { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
};

/**
 * „Erkundet" (TravTrack plan L1): where the account has been, as zoom-14
 * tiles over a fog — no dots at any zoom, no time. The server draws privacy
 * zones as explored ground when explored tiles border them; the legend says
 * so. The visible box is requested after every move; large answers use parent tiles.
 */
export default function TrackExploredMap(): JSX.Element {
  const { t } = useTranslation(["track"]);
  const mapStyle = useBasemapStyle();
  const [cells, setCells] = useState<ExploredCell[]>([]);
  const [zoom, setZoom] = useState(1);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const request = useRef(0);
  const framed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const data = useMemo(() => cellsGeoJson(cells, zoom), [cells, zoom]);

  const load = useCallback((map: MapLibreMap) => {
    const id = ++request.current;
    setZoom(map.getZoom());
    travTrackApi
      .explored(viewBox(boundsOf(map)), map.getZoom())
      .then((answer) => {
        if (id !== request.current) return;
        setStatus({ kind: "idle" });
        setCells(answer);
        // The first answer frames the explored ground once; after that the reader steers.
        if (!framed.current && answer.length > 0) {
          framed.current = true;
          map.fitBounds(cellsExtent(answer), { padding: 32, maxZoom: 12, duration: 0 });
        }
      })
      .catch((err: unknown) => {
        if (id !== request.current) return;
        const key = trackErrorKey(err);
        if (key === "track:explored.zoomIn") setStatus({ kind: "zoomIn" });
        else if (key === "track:explored.preparing") {
          // Nothing is drawn until the server can answer the whole map.
          setCells([]);
          setStatus({ kind: "preparing" });
        } else if (key === "track:explored.unavailable") {
          // Refused whole: nothing of the map stays drawn.
          setCells([]);
          setStatus({ kind: "failed", key });
        } else {
          logger.warn("TravTrack explored map could not be loaded", err);
          setStatus({ kind: "failed", key });
        }
      });
  }, []);

  const settle = useCallback(
    (e: MapLibreEvent) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => load(e.target), SETTLE_MS);
    },
    [load]
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  return (
    <div className="flex flex-col gap-2">
      <div
        className="relative h-[calc(100dvh-14rem)] min-h-[28rem] w-full overflow-hidden rounded-md border border-[var(--color-border)]"
        data-testid="track-explored-map"
        role="img"
        aria-label={t("track:explored.map")}
      >
        <MapGL
          reuseMaps={reuseMapsEnabled()}
          initialViewState={{ longitude: 10, latitude: 30, zoom: 1 }}
          attributionControl={{ compact: true }}
          mapStyle={mapStyle}
          style={{ position: "absolute", inset: "0" }}
          onLoad={(e): void => load(e.target)}
          onMoveEnd={settle}
        >
          <Source id="track-explored-fog-source" type="geojson" data={FOG}>
            <Layer
              id="track-explored-fog"
              type="fill"
              paint={{ "fill-color": FOG_COLOR, "fill-opacity": 0.45 }}
            />
          </Source>
          <Source id="track-explored-cells-source" type="geojson" data={data} tolerance={0}>
            <Layer
              id="track-explored-cells"
              type="fill"
              paint={{ "fill-color": CELL_COLOR, "fill-opacity": 0.55 }}
            />
            <Layer
              id="track-explored-outline"
              type="line"
              paint={{
                "line-color": CELL_COLOR,
                "line-width": exploredLineWidth,
                "line-opacity": 0.8,
              }}
            />
          </Source>
          <SharedMapOverlays />
        </MapGL>
      </div>
      {status.kind === "zoomIn" && (
        <p className="t-caption" role="status" style={{ color: token("warn") }}>
          {t("track:explored.zoomIn")}
        </p>
      )}
      {status.kind === "preparing" && (
        <p className="t-caption" role="status">
          {t("track:explored.preparing")}
        </p>
      )}
      {status.kind === "failed" && <InlineError>{t(status.key)}</InlineError>}
      <p className="t-caption">{t("track:explored.legend")}</p>
      <p className="t-caption">{t("track:explored.zones")}</p>
    </div>
  );
}
