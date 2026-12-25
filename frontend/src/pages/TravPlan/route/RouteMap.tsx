import { useEffect, useMemo, useRef, useState } from "react";
import MapGL, { Layer, Marker, Source, type MapRef } from "react-map-gl/maplibre";
import { Button, Select, token } from "../../../components/ui";
import { SharedMapOverlays } from "../../../components/map/SharedMapOverlays";
import { useBasemapStyle } from "../../../components/map/useBasemapStyle";
import { useTranslation } from "../../../hooks/useTranslation";
import type { PlanStage, PlanStation } from "../../../lib/api/travplan";
import { reuseMapsEnabled } from "../../../lib/mapReuse";

/**
 * MapLibre cannot read CSS custom properties, so the token is resolved to the colour the page is
 * drawn with right now. The fallback is a neutral grey, never a brand colour guessed here.
 */
function tokenColor(name: string): string {
  if (typeof document === "undefined") return "rgb(128, 128, 128)";
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue("--ts-" + name)
    .trim();
  return value || "rgb(128, 128, 128)";
}

const FIT_PADDING = 56;
const MAX_ZOOM = 9;
/** Places closer than this (about 100 m) share one marker: Palermo arrived and Palermo left. */
const SAME_PLACE_DEG = 0.001;

export interface MarkerGroup {
  /** The first station at this place; tapping the marker opens it. */
  station: PlanStation;
  /** 1-based positions of every station at this place, in route order. */
  numbers: number[];
}

/** One marker per place, so a port the route leaves from again is not drawn twice on itself. */
export function markerGroups(stations: PlanStation[]): MarkerGroup[] {
  return stations.reduce<MarkerGroup[]>((groups, s, i) => {
    const same = groups.find(
      (g) =>
        Math.abs(g.station.place.lat - s.place.lat) < SAME_PLACE_DEG &&
        Math.abs(g.station.place.lon - s.place.lon) < SAME_PLACE_DEG
    );
    return same
      ? groups.map((g) => (g === same ? { ...g, numbers: [...g.numbers, i + 1] } : g))
      : [...groups, { station: s, numbers: [i + 1] }];
  }, []);
}

/**
 * Which stay a marker drags. One marker can stand for several stays at one place (a start that is
 * also the way home, a place visited twice): the looked-at one when it may move, else the first
 * that may, else none.
 */
export function dragTarget(
  stations: PlanStation[],
  numbers: number[],
  selectedId: string | null,
  movable?: (station: PlanStation) => boolean
): PlanStation | null {
  const members = numbers.map((n) => stations[n - 1]).filter(Boolean);
  return (
    members.find((m) => m.id === selectedId && movable?.(m)) ??
    members.find((m) => movable?.(m)) ??
    null
  );
}

/** The route as the plan holds it: stations in order, joined by the chords the stages describe. */
export default function RouteMap({
  stations,
  stages,
  handedOver,
  selectedId = null,
  onSelect,
  height = "32rem",
  movable,
  onMove,
  onPick,
}: {
  stations: PlanStation[];
  stages?: PlanStage[];
  /** Stations already in the logbook are drawn in the "good" colour. */
  handedOver: ReadonlySet<string>;
  /** The station being looked at; its marker is ringed. */
  selectedId?: string | null;
  /** Tapping a marker opens its station. */
  onSelect?: (stationId: string) => void;
  /** CSS height of the map box; the days screen sizes it to the window. */
  height?: string;
  /** Which markers may be dragged; a fixed night (booked, start, way home) is not. */
  movable?: (station: PlanStation) => boolean;
  /** A marker dropped somewhere else; the marker returns until the plan says where it is. */
  onMove?: (stationId: string, at: { lat: number; lon: number }) => void;
  /** A tap on the map itself, not on a marker. */
  onPick?: (at: { lat: number; lon: number }) => void;
}) {
  const { t } = useTranslation("travplan"),
    mapStyle = useBasemapStyle(),
    mapRef = useRef<MapRef | null>(null),
    // A drag ends in a click on the marker; that click is not a selection.
    dragged = useRef(false),
    // Bumped after a drag so the markers are drawn where the plan has them again.
    [dropCount, setDropCount] = useState(0);
  const [focus, setFocus] = useState("");
  const legs = useMemo(
    () =>
      stations.slice(1).flatMap((to, i) => {
        const from = stations[i];
        const leg = stages?.find((g) => g.fromStationId === from.id && g.toStationId === to.id);
        return stages && !leg ? [] : [{ from, to, leg, number: i + 1 }];
      }),
    [stations, stages]
  );
  const focused = legs.find((l) => l.leg?.id === focus);
  const line = useMemo<GeoJSON.FeatureCollection<GeoJSON.LineString>>(
    () => ({
      type: "FeatureCollection",
      features: legs.map(({ from, to, leg }) => ({
        type: "Feature" as const,
        properties: { sea: leg?.mode === "ferry" },
        geometry: {
          type: "LineString" as const,
          coordinates: [
            [from.place.lon, from.place.lat],
            [to.place.lon, to.place.lat],
          ],
        },
      })),
    }),
    [legs]
  );
  const bounds = useMemo<[[number, number], [number, number]] | null>(() => {
    const visible = focused ? [focused.from, focused.to] : stations;
    if (!visible.length) return null;
    const lons = visible.map((s) => s.place.lon),
      lats = visible.map((s) => s.place.lat);
    return [
      [Math.min(...lons), Math.min(...lats)],
      [Math.max(...lons), Math.max(...lats)],
    ];
  }, [stations, focused]);
  // A route that grows or shrinks is shown whole again; the first frame uses initialViewState.
  useEffect(() => {
    const map = mapRef.current?.getMap();
    if (map && bounds)
      map.fitBounds(bounds, { padding: FIT_PADDING, maxZoom: focused ? 14 : MAX_ZOOM });
  }, [bounds, focused]);
  const accent = tokenColor("accent"),
    good = tokenColor("good"),
    ink = tokenColor("accent-text");
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {stages && legs.length > 1 && (
        <Select
          aria-label={t("camper.focus")}
          value={focused?.leg?.id ?? ""}
          onChange={(event) => setFocus(event.target.value)}
          style={{ width: "100%", minWidth: 0 }}
        >
          <option value="">{t("camper.whole")}</option>
          {legs.map(
            ({ leg, number, from, to }) =>
              leg && (
                <option value={leg.id} key={leg.id}>
                  {number} · {t("route.mode." + leg.mode)} · {from.title} → {to.title}
                </option>
              )
          )}
        </Select>
      )}
      <div
        role="img"
        aria-label={t("route.map.label", { count: stations.length })}
        style={{
          position: "relative",
          height,
          overflow: "hidden",
          borderRadius: token("radius-card"),
          border: `thin solid ${token("border")}`,
        }}
      >
        <MapGL
          ref={mapRef}
          reuseMaps={reuseMapsEnabled()}
          initialViewState={
            bounds
              ? { bounds, fitBoundsOptions: { padding: FIT_PADDING, maxZoom: MAX_ZOOM } }
              : { longitude: 10, latitude: 50, zoom: 3 }
          }
          attributionControl={{ compact: true }}
          mapStyle={mapStyle}
          style={{ position: "absolute", inset: "0" }}
          onClick={onPick ? (e) => onPick({ lat: e.lngLat.lat, lon: e.lngLat.lng }) : undefined}
        >
          {stations.length > 1 && (
            <Source id="travplan-route" type="geojson" data={line}>
              <Layer
                id="travplan-route-line"
                filter={["==", "sea", false]}
                type="line"
                paint={{ "line-color": accent, "line-width": 3, "line-opacity": 0.85 }}
                layout={{ "line-cap": "round", "line-join": "round" }}
              />
              <Layer
                id="travplan-route-ferry"
                type="line"
                filter={["==", "sea", true]}
                paint={{ "line-color": good, "line-width": 4, "line-dasharray": [2, 2] }}
              />
            </Source>
          )}
          {markerGroups(stations).map(({ station: s, numbers }) => {
            const mover = dragTarget(stations, numbers, selectedId, movable);
            const selected =
              selectedId !== null &&
              stations.some((x, i) => x.id === selectedId && numbers.includes(i + 1));
            return (
              <Marker
                key={s.id + ":" + dropCount}
                longitude={s.place.lon}
                latitude={s.place.lat}
                anchor="center"
                draggable={!!onMove && !!mover}
                onDragStart={() => {
                  dragged.current = true;
                }}
                onDragEnd={(e) => {
                  // The click that ends a drag comes before any timer: it is swallowed, the next is not.
                  window.setTimeout(() => {
                    dragged.current = false;
                  });
                  setDropCount((n) => n + 1);
                  if (mover) onMove?.(mover.id, { lat: e.lngLat.lat, lon: e.lngLat.lng });
                }}
              >
                <Button
                  aria-label={t("route.map.marker", { n: numbers.join(", "), place: s.title })}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!dragged.current) onSelect?.(s.id);
                  }}
                  style={{
                    minWidth: "2.25rem",
                    height: "2.25rem",
                    padding: "0 0.4rem",
                    display: "grid",
                    placeItems: "center",
                    borderRadius: token("radius-pill"),
                    background: handedOver.has(s.id) ? good : accent,
                    color: ink,
                    fontWeight: 700,
                    fontSize: "0.8rem",
                    border: `thick solid ${selected ? ink : token("surface")}`,
                    cursor: onSelect ? "pointer" : "default",
                  }}
                >
                  {numbers.join(" · ")}
                </Button>
              </Marker>
            );
          })}
          <SharedMapOverlays />
        </MapGL>
      </div>
    </div>
  );
}
