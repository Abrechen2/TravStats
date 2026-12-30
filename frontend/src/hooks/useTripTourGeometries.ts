import { useEffect, useMemo, useState } from "react";
import { toursApi } from "../lib/api/tours";
import { roadtripsApi } from "../lib/api/roadtrips";
import { legDays } from "../lib/roadtrip/legDays";
import { tourIndexApi, type TourGeometryEntry } from "../lib/api/tourIndex";
import { hexToRgb } from "../lib/domainColor";
import { roadtripLineHex } from "../lib/roadtripColor";
import { useRoadtripColorStore } from "../store/roadtripColorStore";
import { logger } from "../lib/logger";
import type { TourGeometry, TourRoute } from "../types/tour";
import type { RoadtripStation } from "../types/roadtrip";
import { useDomainColors } from "./useDomainColors";

export interface TripTourGeometries {
  geometries: TourGeometryEntry[];
  stations: RoadtripStation[];
  /** The tours could not be loaded — the map must say so, not look tourless. */
  failed: boolean;
}

const NONE: TourGeometryEntry[] = [];

/** One tour's recordings as a line layer: for a day tour the track IS the route. */
async function recordingGeometry(tripId: string, route: TourRoute): Promise<TourGeometry | null> {
  const tracks = await toursApi.tracks.list(tripId, route.id);
  if (tracks.length === 0) return null;
  const full = await Promise.all(tracks.map((tr) => toursApi.tracks.get(tripId, route.id, tr.id)));
  return {
    type: "FeatureCollection",
    features: full.map((tr) => ({
      type: "Feature",
      geometry: { type: "LineString", coordinates: [...tr.geometry] },
      properties: {
        legId: `track:${tr.id}`,
        source: "track",
        mode: route.mode,
        confidence: "high",
        distanceKm: tracks.find((x) => x.id === tr.id)?.distanceKm ?? 0,
      },
    })),
  };
}

async function roadtripDetail(route: TourRoute) {
  if (route.kind !== "roadtrip") return null;
  try {
    const detail = await roadtripsApi.get(route.id);
    return {
      days: Object.fromEntries(legDays(detail.stations, detail.legs)),
      stations: detail.stations.filter(
        (s) => s.state !== "via" && Number.isFinite(s.lat) && Number.isFinite(s.lon)
      ),
    };
  } catch (err: unknown) {
    logger.warn("useTripTourGeometries: could not read roadtrip stations", err);
    return null;
  }
}

/**
 * The lines of a trip's tours, for the trip map (spec 2026-08-29 §9.2: "TripMap
 * gains one PathLayer per section"). The route editor and the roadtrip page
 * already drew them; the trip's own "Karte" tab showed only the stations
 * (acceptance run, 2026-09-26).
 *
 * The planned/routed legs come from ONE batch call, the recordings per tour —
 * the same two sources the route editor draws. Each domain gates its own routes.
 */
export function useTripTourGeometries(
  tripId: string,
  tours: boolean,
  roadtrips: boolean
): TripTourGeometries {
  const { colorOf } = useDomainColors();
  const roadtripHex = colorOf("roadtrip");
  const roadtripMode = useRoadtripColorStore((st) => st.mode);
  const key = JSON.stringify([tripId, tours, roadtrips]);
  const [result, setLoaded] = useState<{
    key: string;
    routes: TourRoute[];
    lines: TourGeometryEntry[];
    stations: RoadtripStation[];
    failed: boolean;
  }>();
  const loaded = result?.key === key ? result : undefined;
  useEffect(() => {
    if (!tours && !roadtrips) return;
    let cancelled = false;

    void (async (): Promise<void> => {
      try {
        const routes = (await toursApi.list(tripId)).filter((r) =>
          r.kind === "roadtrip" ? roadtrips : tours
        );
        if (routes.length === 0) {
          if (!cancelled) setLoaded({ key, routes, lines: [], stations: [], failed: false });
          return;
        }
        let incomplete = false;
        function missing(err: unknown) {
          incomplete = true;
          logger.warn("useTripTourGeometries: route layer unavailable", err);
          return null;
        }
        const [planned, recorded, details] = await Promise.all([
          tourIndexApi.geometryBatch(routes.map((r) => r.id)).catch(missing),
          Promise.all(routes.map((r) => recordingGeometry(tripId, r).catch(missing))),
          Promise.all(routes.map((r) => roadtripDetail(r))),
        ]);
        if (cancelled) return;
        const lines: TourGeometryEntry[] = [];
        routes.forEach((route, i) => {
          const legs = planned?.get(route.id);
          if (legs)
            lines.push({
              routeId: route.id,
              name: route.name,
              geometry: legs,
              date: route.date,
              legDays: details[i]?.days,
            });
          const track = recorded[i];
          if (track)
            lines.push({
              routeId: `${route.id}:tracks`,
              name: route.name,
              geometry: track,
              date: route.date,
            });
        });
        setLoaded({
          key,
          routes,
          lines,
          stations: details.flatMap((d) => d?.stations ?? []),
          failed: incomplete || routes.some((r, i) => r.kind === "roadtrip" && !details[i]),
        });
      } catch (err: unknown) {
        if (cancelled) return;
        logger.warn("useTripTourGeometries: failed to load the trip's tours", err);
        setLoaded({ key, routes: [], lines: [], stations: [], failed: true });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tripId, tours, roadtrips, key]);

  // Coloured here, not in the fetch, so a new roadtrip hue recolours without a
  // refetch. A day tour keeps the one tour hue and the thinner line; a
  // roadtrip takes its domain colour and the heavier one (`buildTourPaths`).
  const geometries = useMemo(() => {
    if (!loaded || loaded.lines.length === 0) return NONE;
    const roadtrips = new Map(
      loaded.routes.filter((r) => r.kind === "roadtrip").map((r) => [r.id, r])
    );
    return loaded.lines.map((line) => {
      const roadtrip = roadtrips.get(line.routeId.replace(/:tracks$/, ""));
      return roadtrip
        ? {
            ...line,
            rgb: hexToRgb(roadtripLineHex(roadtripMode, roadtrip, roadtripHex)),
            isRoadtrip: true,
          }
        : line;
    });
  }, [loaded, roadtripHex, roadtripMode]);

  return { geometries, failed: loaded?.failed ?? false, stations: loaded?.stations ?? [] };
}
