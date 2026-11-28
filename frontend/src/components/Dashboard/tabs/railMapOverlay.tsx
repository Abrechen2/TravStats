import { useRoutesVisible } from "../../../store/mapRoutesStore";
import { useMemo } from "react";
import type { JSX } from "react";
import type { ActivityDates } from "../../Globe/timeSliderUtils";
import type { Layer } from "@deck.gl/core";
import {
  buildRailDeckLayers,
  buildRailPaths,
  buildRailStations,
  RAIL_PATH_GLOBE_ALTITUDE_M,
  type RailPathSource,
  type RailPathSourceKind,
} from "../../layers/railPathsLayer";
import { buildStationLabelLayers, type StationLabelGroup } from "../../layers/stationLabelsLayer";
import type { LabelsMode } from "../../map/labelPriority";
import { hexToRgb } from "../../../lib/domainColor";
import { journeyFromRail } from "../../map/cards/journeys/journeyNormalize";
import { withJourneyCards } from "../../map/cards/journeys/journeyLayerCards";
import { buildPlannedMarkerLegendRow, legendRow, type LegendRowFn } from "./allTabLegendRows";
import { useDashboardRail } from "../../../hooks/useDashboardRail";
import type { RailJourney } from "../../../types/rail";
import { useDomainColors } from "../../../hooks/useDomainColors";
import { useDashboardFilterStore } from "../../../store/dashboardFilterStore";
import { partitionByWindow, type TimeWindow } from "../../../lib/timeWindow";
import { useOverlayAppearance } from "../../../store/overlayAppearanceStore";
import { useMapLabelsModeStore } from "../../../store/mapLabelsModeStore";

type Translate = (key: string) => string;

/** The map panel's section for this domain (forgejo#198). */
export interface RailMapStyle {
  lineWidth: number;
  stationSize: number;
  /** The map's label reveal, which the station names follow (forgejo#320). Absent = "important". */
  labelsMode?: LabelsMode;
}

const DEFAULT_RAIL_STYLE: RailMapStyle = { lineWidth: 1, stationSize: 1, labelsMode: "important" };

/**
 * The rail layer and its legend for the dashboard maps — the rail tab and the
 * "Alle" map share it, so the two can never draw rail differently.
 *
 * The colour comes in as the domain colour store's value, resolved by the
 * caller; the legend swatch is built from the SAME value, so a user who
 * repaints rail sees the new colour on the line and in the key together.
 *
 * `style` is the map panel's rail section (forgejo#198) — line width and
 * station size, read from `useOverlayAppearance` by every caller — and the
 * panel's label reveal, which the station names follow (forgejo#320). The
 * names are built from the same journeys as the lines and painted in the same
 * colour, so a filtered-out domain names no station.
 */
export function buildRailMapLayers(
  journeys: readonly (RailPathSource & Partial<RailJourney>)[],
  colorHex: string,
  onGlobe: boolean,
  idPrefix = "dashboard-rail",
  style: RailMapStyle = DEFAULT_RAIL_STYLE
): Layer[] {
  const color = hexToRgb(colorHex);
  const lines = buildRailDeckLayers(buildRailPaths(journeys), buildRailStations(journeys), {
    color,
    altitudeM: onGlobe ? RAIL_PATH_GLOBE_ALTITUDE_M : 0,
    idPrefix,
    widthScale: style.lineWidth,
    stationSize: style.stationSize,
  });
  const labels = buildStationLabelLayers([{ rides: journeys, color }], {
    labelsMode: style.labelsMode ?? "important",
    idPrefix,
    onGlobe,
  });
  // Every line and station answers a hover and a click (forgejo#323).
  return [...withJourneyCards(lines, journeys.map(journeyFromRail), color), ...labels];
}

/** The rail style the user set in the map panel, memoised for a layer `useMemo`. */
export function useRailMapStyle(): RailMapStyle {
  const { railLineWidth, railStationSize } = useOverlayAppearance();
  const labelsMode = useMapLabelsModeStore((s) => s.mode);
  return useMemo(
    () => ({ lineWidth: railLineWidth, stationSize: railStationSize, labelsMode }),
    [railLineWidth, railStationSize, labelsMode]
  );
}

/**
 * One legend key per actual line source, so a translation key never claims a
 * different source than the one that drew the line — "(Transitous)" for
 * every firmly-drawn line used to cover BRouter's offline demo routing and a
 * self-hosted OpenRailRouting too, neither of which is Transitous.
 */
const SOURCE_KEYS: Record<RailPathSourceKind, string> = {
  transitous: "dashboard:legend.railTraced",
  openrailrouting: "dashboard:legend.railRouted",
  brouter: "dashboard:legend.railBrouter",
  manual: "dashboard:legend.railManual",
  straight: "dashboard:legend.railStraight",
};

/**
 * One row per kind of line actually on the map — Transitous, OpenRailRouting,
 * BRouter and the straight-line chord are different claims, so each gets its
 * own key, and only the ones actually drawn appear.
 */
export function buildRailLegendRows(
  journeys: readonly RailPathSource[],
  colorHex: string,
  t: Translate,
  legendRow: LegendRowFn
): JSX.Element[] {
  const paths = buildRailPaths(journeys);
  const rows: JSX.Element[] = [];
  const [r, g, b] = hexToRgb(colorHex);
  for (const source of [
    "transitous",
    "openrailrouting",
    "brouter",
    "manual",
    "straight",
  ] as const) {
    if (!paths.some((p) => p.source === source)) continue;
    const rgba = source === "straight" ? `rgba(${r},${g},${b},0.67)` : `rgb(${r},${g},${b})`;
    rows.push(legendRow(rgba, t(SOURCE_KEYS[source]), `rail-${source}`));
  }
  if (buildRailStations(journeys).some((s) => s.plannedOnly)) {
    rows.push(buildPlannedMarkerLegendRow(t));
  }
  return rows;
}

export interface RailOverlay {
  layers: Layer[];
  legendRows: JSX.Element[];
  /** The drawn journeys and their colour, for the map's ONE station-label pass. */
  stations: StationLabelGroup;
  /** Departure instant of every drawn journey, for the globe's activity histogram. */
  dates: ActivityDates["dates"];
  /** Journeys hidden for want of a date while the globe's time window is active. */
  undated: number;
}

/**
 * The rail layer of the "Alle" map, as one hook so that 800-line tab gains a
 * line rather than a block. `show` must already carry every gate — the beta
 * switch, the user's domain, and the map's own domain chip — because it gates
 * the fetch as well as the drawing.
 */
export function useRailOverlay(
  show: boolean,
  onGlobe: boolean,
  t: Translate,
  window: TimeWindow | null = null
): RailOverlay {
  const year = useDashboardFilterStore((s) => s.year);
  const { journeys } = useDashboardRail(show, year);
  const { colorOf } = useDomainColors();
  const color = colorOf("rail");
  const style = useRailMapStyle();
  const linesShown = useRoutesVisible("rail");
  const part = useMemo(
    () =>
      partitionByWindow<RailPathSource & Partial<RailJourney>>(
        show ? journeys : EMPTY,
        window,
        (j) => [[j.departureTime, j.arrivalTime]]
      ),
    [show, journeys, window]
  );
  const drawn = part.shown;
  // The station names are left to the map's single pass across all three
  // ground domains (`useTransportOverlays`), so they are not drawn here.
  const layers = useMemo(
    () => buildRailMapLayers(drawn, color, onGlobe, "all-rail", { ...style, labelsMode: "off" }),
    [drawn, color, onGlobe, style]
  );
  const stations = useMemo(() => ({ rides: drawn, color: hexToRgb(color) }), [drawn, color]);
  const dates = useMemo(() => (show ? journeys : []).map((j) => j.departureTime), [show, journeys]);
  return {
    layers,
    legendRows: linesShown ? buildRailLegendRows(drawn, color, t, legendRow) : [],
    stations,
    dates,
    undated: part.undated,
  };
}

const EMPTY: readonly RailPathSource[] = [];
