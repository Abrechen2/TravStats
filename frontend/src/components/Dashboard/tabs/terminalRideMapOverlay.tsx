import { useRoutesVisible } from "../../../store/mapRoutesStore";
import { PLANNED_FILL_ALPHA, PLANNED_RING_PX } from "../../../lib/mapPresence";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { JSX } from "react";
import type { ActivityDates } from "../../Globe/timeSliderUtils";
import { PathLayer, ScatterplotLayer } from "@deck.gl/layers";
import type { Layer } from "@deck.gl/core";
import {
  busPaths,
  terminalPoints,
  terminalRidePath,
  type BusPathDatum,
  type TerminalDatum,
  type TerminalRideLine,
} from "../../Trips/tripBusLayer";
import { RAIL_PATH_GLOBE_ALTITUDE_M } from "../../layers/railPathsLayer";
import {
  buildStationLabelLayers,
  type StationLabelGroup,
  type StationLabelSource,
} from "../../layers/stationLabelsLayer";
import type { LabelsMode } from "../../map/labelPriority";
import { hexToRgb } from "../../../lib/domainColor";
import {
  STATION_DOT_OUTLINE_PX,
  STATION_DOT_OUTLINE_RGBA,
  STATION_DOT_RADIUS_PX,
} from "../../layers/markerDotStyle";
import { journeyFromBus, journeyFromFerry } from "../../map/cards/journeys/journeyNormalize";
import { withJourneyCards } from "../../map/cards/journeys/journeyLayerCards";
import { buildPlannedMarkerLegendRow, legendRow, type LegendRowFn } from "./allTabLegendRows";
import { useDomainColors } from "../../../hooks/useDomainColors";
import { useDashboardFilterStore } from "../../../store/dashboardFilterStore";
import { partitionByWindow, type TimeWindow } from "../../../lib/timeWindow";
import { useDomainVisible } from "../../../hooks/useDomainVisible";
import { logger } from "../../../lib/logger";
import { MapLoadFailedNotice } from "../../map/MapLoadFailedNotice";

type Translate = (key: string) => string;

/** Same widths as rail's: a drawn line firm, the chord between terminals thinner. */
const WIDTH_PX = { drawn: 3, chord: 2 } as const;
/** The chord is drawn fainter, so a straight line never passes for the way taken. */
const CHORD_ALPHA = 170;

/**
 * The line of a ride between two terminals on the "Alle" map — a bus ride
 * (forgejo#180) or a ferry crossing: its stored line where there is one (a
 * routed road, a hand-drawn sea lane), else the chord between the two
 * terminals (`busPaths`, the trip map's own rule, so the two maps cannot draw
 * a ride differently). The colour is the domain colour store's value, and the
 * legend is built from the same value and the same paths, so a repainted
 * domain shows the new colour on the line and in the key together, and the key
 * never names a kind of line the map does not draw. Lifted on the globe like
 * rail, or it z-fights with the sphere.
 *
 * The terminals' names (forgejo#320) come from the same rides in the same
 * colour, revealed by the map's `labelsMode` like the airport names.
 *
 * The terminals themselves are the plain station dot every line domain draws
 * (rail's, a same-station rental's) — they used to have none, which left the
 * endpoint card of forgejo#323 nothing to click. Lines and dots both answer a
 * hover and a click through `withJourneyCards`.
 */
export function buildTerminalRideMapLayers(
  rides: readonly (TerminalRideLine & StationLabelSource)[],
  colorHex: string,
  onGlobe: boolean,
  idPrefix: string,
  labelsMode: LabelsMode = "important",
  domain: "bus" | "ferry" = "bus"
): Layer[] {
  const lines = buildTerminalRideLines(rides, colorHex, onGlobe, idPrefix, true);
  if (lines.length === 0) return [];
  const color = hexToRgb(colorHex);
  const journeys = rides.map(domain === "ferry" ? journeyFromFerry : journeyFromBus);
  return [
    ...withJourneyCards(lines, journeys, color),
    ...buildStationLabelLayers([{ rides, color }], { labelsMode, idPrefix, onGlobe }),
  ];
}

/**
 * The lines and terminal dots alone — what the dashboard draws, without its
 * cards and names. A ride's detail page draws its one ride with these, not
 * pickable, so the two maps cannot draw the same ride two ways.
 */
export function buildTerminalRideLines(
  rides: readonly TerminalRideLine[],
  colorHex: string,
  onGlobe: boolean,
  idPrefix: string,
  pickable: boolean
): Layer[] {
  const data = busPaths(rides);
  if (data.length === 0) return [];
  const [r, g, b] = hexToRgb(colorHex);
  const altitude = onGlobe ? RAIL_PATH_GLOBE_ALTITUDE_M : 0;
  return [
    new PathLayer<BusPathDatum>({
      id: `${idPrefix}-paths`,
      data,
      getPath: (d) => terminalRidePath(d, altitude),
      getColor: (d) => [r, g, b, d.routed ? 255 : CHORD_ALPHA],
      getWidth: (d) => (d.routed ? WIDTH_PX.drawn : WIDTH_PX.chord),
      widthUnits: "pixels",
      capRounded: true,
      jointRounded: true,
      pickable,
      updateTriggers: { getColor: colorHex, getPath: altitude },
    }),
    new ScatterplotLayer<TerminalDatum>({
      id: `${idPrefix}-terminals`,
      data: terminalPoints(rides),
      getPosition: (d) => (altitude === 0 ? d.position : [d.position[0], d.position[1], altitude]),
      getFillColor: (d) => [r, g, b, d.plannedOnly ? PLANNED_FILL_ALPHA : 255],
      getLineColor: (d) => (d.plannedOnly ? [r, g, b, 255] : STATION_DOT_OUTLINE_RGBA),
      lineWidthUnits: "pixels",
      getLineWidth: (d) => (d.plannedOnly ? PLANNED_RING_PX : STATION_DOT_OUTLINE_PX),
      stroked: true,
      radiusUnits: "pixels",
      getRadius: STATION_DOT_RADIUS_PX,
      pickable,
      updateTriggers: { getFillColor: colorHex, getPosition: altitude },
    }),
  ];
}

/** The legend's words and row keys for one domain's two kinds of line. */
export interface TerminalRideLegendKeys {
  /** The label when only drawn lines are on the map ("Bus"). */
  only: string;
  /** The drawn line's label when chords are on the map too. */
  drawn: string;
  /** The chord's label ("Luftlinie"). */
  straight: string;
  drawnRow: string;
  straightRow: string;
}

/** One key per kind of line actually on the map. */
export function buildTerminalRideLegendRows(
  rides: readonly TerminalRideLine[],
  colorHex: string,
  t: Translate,
  row: LegendRowFn,
  keys: TerminalRideLegendKeys
): JSX.Element[] {
  const paths = busPaths(rides);
  const [r, g, b] = hexToRgb(colorHex);
  const rows: JSX.Element[] = [];
  const hasDrawn = paths.some((p) => p.routed);
  const hasChord = paths.some((p) => !p.routed);
  // "Luftlinie" is said only when a chord is actually drawn. A map of drawn
  // lines alone is just the domain; the two kinds are told apart only when
  // both are on the map.
  if (hasDrawn) {
    rows.push(row(`rgb(${r},${g},${b})`, t(hasChord ? keys.drawn : keys.only), keys.drawnRow));
  }
  if (hasChord) {
    const faint = `rgba(${r},${g},${b},${(CHORD_ALPHA / 255).toFixed(2)})`;
    rows.push(row(faint, t(keys.straight), keys.straightRow));
  }
  if (terminalPoints(rides).some((p) => p.plannedOnly)) rows.push(buildPlannedMarkerLegendRow(t));
  return rows;
}

/**
 * Every ride the map draws, for one year or all. `enabled` gates the FETCH,
 * not just the drawing — a domain behind the beta switch or switched off by
 * the user never reaches the network. A failed load is logged AND reported as
 * `failed` with a `reload`, so the map can say it instead of looking like a
 * domain with no rides (forgejo#405: the dedicated tab would otherwise show
 * "no rides" for a server error).
 */
export function useDashboardRides<R extends TerminalRideLine>(
  enabled: boolean,
  year: number | null,
  load: (query: { year?: number }) => Promise<R[]>,
  what: string
): { rides: R[]; loading: boolean; failed: boolean; reload: () => void } {
  const [rides, setRides] = useState<R[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setFailed(false);
    if (!enabled) {
      setRides([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void load(year === null ? {} : { year })
      .then((all) => {
        if (!cancelled) setRides(all);
      })
      .catch((err: unknown) => {
        logger.error(`useDashboardRides: failed to load ${what}`, err);
        if (!cancelled) {
          setRides([]);
          setFailed(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // `load` is a module-level api method and `what` only names the log line; the fetch follows the gate, the year and a retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, [enabled, year, attempt]);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { rides, loading, failed, reload };
}

export interface TerminalRideOverlay {
  layers: Layer[];
  legendRows: JSX.Element[];
  /** The drawn rides and their colour, for the map's ONE station-label pass. */
  stations: StationLabelGroup;
  /** Departure instant of every drawn ride, for the globe's activity histogram. */
  dates: ActivityDates["dates"];
  /** Still loading (the dedicated tab says so rather than "no rides"). */
  loading: boolean;
  /** How many rides are drawn, for the dedicated tab's empty state. */
  count: number;
  /** Rides hidden for want of a date while the globe's time window is active. */
  undated: number;
  /** The notice over the map when the rides could not be loaded; null otherwise. */
  status: JSX.Element | null;
}

export interface TerminalRideOverlaySpec<R extends TerminalRideLine & StationLabelSource> {
  domain: "bus" | "ferry";
  idPrefix: string;
  legend: TerminalRideLegendKeys;
  load: (query: { year?: number }) => Promise<R[]>;
}

/**
 * One domain's layer of the "Alle" map as one hook. `wanted` is the map's own
 * condition (the filter row, the overlay view); the domain gate — its beta
 * switch AND the user's domain — is added here, so a hidden domain never
 * reaches the network.
 */
export function useTerminalRideOverlay<R extends TerminalRideLine & StationLabelSource>(
  spec: TerminalRideOverlaySpec<R>,
  wanted: boolean,
  onGlobe: boolean,
  t: Translate,
  window: TimeWindow | null = null
): TerminalRideOverlay {
  const show = useDomainVisible(spec.domain) && wanted;
  const year = useDashboardFilterStore((s) => s.year);
  const { rides, loading, failed, reload } = useDashboardRides(show, year, spec.load, spec.domain);
  const { colorOf } = useDomainColors();
  const color = colorOf(spec.domain);
  const linesShown = useRoutesVisible(spec.domain);
  const part = useMemo(
    () =>
      partitionByWindow(show ? rides : EMPTY, window, (r) => [[r.departureTime, r.arrivalTime]]),
    [show, rides, window]
  );
  const drawn = part.shown;
  // The station names are left to the map's single pass across all three
  // ground domains (`useTransportOverlays`), so they are not drawn here.
  const layers = useMemo(
    () => buildTerminalRideMapLayers(drawn, color, onGlobe, spec.idPrefix, "off", spec.domain),
    [drawn, color, onGlobe, spec.idPrefix, spec.domain]
  );
  const stations = useMemo(() => ({ rides: drawn, color: hexToRgb(color) }), [drawn, color]);
  const dates = useMemo(
    () => (show ? rides : []).map((r) => r.departureTime ?? null),
    [show, rides]
  );
  return {
    layers,
    legendRows: linesShown
      ? buildTerminalRideLegendRows(drawn, color, t, legendRow, spec.legend)
      : [],
    stations,
    dates,
    loading: show && loading,
    count: drawn.length,
    undated: part.undated,
    status:
      show && failed ? (
        <MapLoadFailedNotice
          key={`${spec.domain}-load-failed`}
          messageKey={`map:loadFailed.${spec.domain === "bus" ? "buses" : "ferries"}`}
          onRetry={reload}
        />
      ) : null,
  };
}

const EMPTY: readonly (TerminalRideLine & StationLabelSource)[] = [];
