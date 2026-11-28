import { useCallback, useEffect, useMemo, useState } from "react";
import type { JSX } from "react";
import type { ActivityDates } from "../../Globe/timeSliderUtils";
import type { Layer } from "@deck.gl/core";
import {
  RENTAL_GLOBE_ALTITUDE_M,
  buildRentalDeckLayers,
  buildRentalLinks,
  buildRentalPoints,
  type RentalMapSource,
} from "../../layers/rentalLayer";
import { hexToRgb } from "../../../lib/domainColor";
import { journeyFromRental } from "../../map/cards/journeys/journeyNormalize";
import { withJourneyCards } from "../../map/cards/journeys/journeyLayerCards";
import { buildPlannedMarkerLegendRow, legendRow, type LegendRowFn } from "./allTabLegendRows";
import { useDomainColors } from "../../../hooks/useDomainColors";
import { useDashboardFilterStore } from "../../../store/dashboardFilterStore";
import { partitionByWindow, type TimeWindow } from "../../../lib/timeWindow";
import { useOverlayAppearance } from "../../../store/overlayAppearanceStore";
import { rentalApi } from "../../../lib/api/rental";
import type { RentalBooking } from "../../../types/rental";
import { logger } from "../../../lib/logger";
import { MapLoadFailedNotice } from "../../map/MapLoadFailedNotice";
import { useRoutesVisible } from "../../../store/mapRoutesStore";

type Translate = (key: string) => string;

/** The map panel's section for this domain (forgejo#198). */
export interface RentalMapStyle {
  lineWidth: number;
  markerSize: number;
  showLine: boolean;
}

const DEFAULT_RENTAL_STYLE: RentalMapStyle = { lineWidth: 1, markerSize: 1, showLine: true };

/**
 * The rental layer and its legend for the "Alle" map (spec
 * 2026-10-01-rental-domain-design §6, D1 a). Layer and legend take the SAME
 * colour from the domain colour store, so a repainted rental shows the new
 * colour on the map and in the key together (the map colour invariant).
 *
 * `style` is the map panel's rental section (forgejo#198): link width, marker
 * size, and whether the dashed one-way link is drawn at all. Layer and legend
 * take the SAME style, so a hidden link or hidden markers leave no key behind.
 */
export function buildRentalMapLayers(
  rentals: readonly (RentalMapSource & Partial<RentalBooking>)[],
  colorHex: string,
  onGlobe: boolean,
  idPrefix = "dashboard-rental",
  style: RentalMapStyle = DEFAULT_RENTAL_STYLE
): Layer[] {
  const links = style.showLine ? buildRentalLinks(rentals) : [];
  const color = hexToRgb(colorHex);
  const layers = buildRentalDeckLayers(buildRentalPoints(rentals), links, {
    color,
    altitudeM: onGlobe ? RENTAL_GLOBE_ALTITUDE_M : 0,
    idPrefix,
    widthScale: style.lineWidth,
    markerSize: style.markerSize,
  });
  // Each link and branch answers a hover and a click (forgejo#323).
  return withJourneyCards(layers, rentals.map(journeyFromRental), color);
}

/** One key per kind of mark actually on the map — never a key for a mark the map does not draw. */
export function buildRentalLegendRows(
  rentals: readonly RentalMapSource[],
  colorHex: string,
  t: Translate,
  row: LegendRowFn,
  style: RentalMapStyle = DEFAULT_RENTAL_STYLE
): JSX.Element[] {
  const [r, g, b] = hexToRgb(colorHex);
  const points = style.markerSize > 0 ? buildRentalPoints(rentals) : [];
  const rows: JSX.Element[] = [];
  if (points.some((p) => p.role === "same")) {
    rows.push(row(`rgb(${r},${g},${b})`, t("dashboard:legend.rentalSame"), "rental-same", "dot"));
  }
  if (points.some((p) => p.role !== "same")) {
    rows.push(row(`rgb(${r},${g},${b})`, t("dashboard:legend.rentalEnds"), "rental-ends", "dot"));
  }
  if (style.showLine && buildRentalLinks(rentals).length > 0) {
    const dash = `repeating-linear-gradient(90deg, rgb(${r},${g},${b}) 0 4px, transparent 4px 7px)`;
    rows.push(row(dash, t("dashboard:legend.rentalOneWay"), "rental-oneway", "line"));
  }
  if (points.some((p) => p.plannedOnly)) rows.push(buildPlannedMarkerLegendRow(t));
  return rows;
}

/** The logbook's page bound; the map reads pages until it has them all. */
const PAGE = 500;

export interface DashboardRentals {
  rentals: RentalBooking[];
  /** The load failed — said on the map, never drawn as "no rentals" (beta.22 UAT). */
  failed: boolean;
  loading: boolean;
  reload: () => void;
}

/**
 * Every rental the map draws, for one year or all. `enabled` gates the FETCH,
 * not just the drawing — a domain switched off by the user never reaches the
 * network. A failed load is logged AND reported as
 * `failed`, with a `reload`, so the map can say it instead of looking empty.
 */
export function useDashboardRentals(enabled: boolean, year: number | null): DashboardRentals {
  const [rentals, setRentals] = useState<RentalBooking[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(enabled);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setFailed(false);
    if (!enabled) {
      setRentals([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const all: RentalBooking[] = [];
        for (let offset = 0; !cancelled; offset += PAGE) {
          const page = await rentalApi.list({ limit: PAGE, offset, year: year ?? undefined });
          all.push(...page.rentals);
          if (all.length >= page.total || page.rentals.length === 0) break;
        }
        if (!cancelled) setRentals(all);
      } catch (err: unknown) {
        logger.error("useDashboardRentals: failed to load rentals", err);
        if (!cancelled) {
          setRentals([]);
          setFailed(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, year, attempt]);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { rentals, failed, loading, reload };
}

export interface RentalOverlay {
  layers: Layer[];
  legendRows: JSX.Element[];
  /** The notice over the map when the rentals could not be loaded; null otherwise. */
  status: JSX.Element | null;
  loading: boolean;
  /** How many rentals are drawn, for the dedicated tab's empty state. */
  count: number;
  /** Pick-up instant of every drawn rental, for the globe's activity histogram. */
  dates: ActivityDates["dates"];
  /** Rentals hidden for want of a date while the globe's time window is active. */
  undated: number;
}

/** The rental layer of the "Alle" map as one hook, so that tab gains a line, not a block. */
export function useRentalOverlay(
  show: boolean,
  onGlobe: boolean,
  t: Translate,
  window: TimeWindow | null = null
): RentalOverlay {
  const year = useDashboardFilterStore((s) => s.year);
  const { rentals, failed, loading, reload } = useDashboardRentals(show, year);
  const { colorOf } = useDomainColors();
  const color = colorOf("rental");
  const { rentalLineWidth, rentalMarkerSize } = useOverlayAppearance();
  const rentalShowLine = useRoutesVisible("rental");
  const style = useMemo<RentalMapStyle>(
    () => ({ lineWidth: rentalLineWidth, markerSize: rentalMarkerSize, showLine: rentalShowLine }),
    [rentalLineWidth, rentalMarkerSize, rentalShowLine]
  );
  const part = useMemo(
    () =>
      partitionByWindow(show ? rentals : EMPTY, window, (r) => [
        [r.times?.pickup?.utc, r.times?.return?.utc],
      ]),
    [show, rentals, window]
  );
  const drawn = part.shown;
  const layers = useMemo(
    () => buildRentalMapLayers(drawn, color, onGlobe, "all-rental", style),
    [drawn, color, onGlobe, style]
  );
  const dates = useMemo(
    () => (show ? rentals : []).map((r) => r.times?.pickup?.utc),
    [show, rentals]
  );
  return {
    layers,
    legendRows: buildRentalLegendRows(drawn, color, t, legendRow, style),
    dates,
    loading: show && loading,
    count: drawn.length,
    undated: part.undated,
    status:
      show && failed ? (
        <MapLoadFailedNotice
          key="rental-load-failed"
          messageKey="map:loadFailed.rentals"
          onRetry={reload}
        />
      ) : null,
  };
}

const EMPTY: readonly RentalBooking[] = [];
