import { createElement, Fragment, useEffect, useMemo } from "react";
import type { JSX } from "react";
import type { Layer } from "@deck.gl/core";
import { useDomainVisible } from "../../../hooks/useDomainVisible";
import { useRailOverlay } from "./railMapOverlay";
import { useRentalOverlay } from "./rentalMapOverlay";
import { useBusOverlay } from "./busMapOverlay";
import { useFerryOverlay } from "./ferryMapOverlay";
import { buildStationLabelLayers } from "../../layers/stationLabelsLayer";
import { useMapLabelsModeStore } from "../../../store/mapLabelsModeStore";
import { useMapCardSelectionStore } from "../../../store/mapCardSelectionStore";
import type { DomainKey } from "../../../shared/domains";
import type { TimeWindow } from "../../../lib/timeWindow";
import type { ActivityDates } from "../../Globe/timeSliderUtils";

type Translate = (key: string) => string;

export interface TransportOverlays {
  /** Rail, bus, ferry and rental lines, in drawing order. */
  layers: Layer[];
  legendRows: JSX.Element[];
  /** Dated rides of the four domains, for the globe's activity histogram. */
  activity: ActivityDates[];
  /** What could not be loaded, said over the map (beta.22 UAT); null when all loaded. */
  status: JSX.Element | null;
  /** Rides hidden for want of a date while the globe's time window is active. */
  undated: number;
}

/**
 * The transport domains on the "Alle" map — rail, bus, ferry and rentals,
 * beside the tours — each behind its own domain gate and its own row of the
 * domain filter. One hook, so the tab gains one line per domain here rather
 * than a block in a file at the size limit; every domain asks the same two
 * conditions, so ferry cannot be the one left out again.
 */
export function useTransportOverlays(
  showTours: boolean,
  isFilterVisible: (key: "rail" | "rental" | "bus" | "ferry") => boolean,
  onGlobe: boolean,
  t: Translate,
  window: TimeWindow | null = null
): TransportOverlays {
  const railOn = useDomainVisible("rail") && showTours && isFilterVisible("rail");
  const rail = useRailOverlay(railOn, onGlobe, t, window);
  const rentalOn = useDomainVisible("rental") && showTours && isFilterVisible("rental");
  const rental = useRentalOverlay(rentalOn, onGlobe, t, window);
  // Bus and ferry add their domain gate inside their hook.
  const busOn = showTours && isFilterVisible("bus");
  const ferryOn = showTours && isFilterVisible("ferry");
  const bus = useBusOverlay(busOn, onGlobe, t, window);
  const ferry = useFerryOverlay(ferryOn, onGlobe, t, window);
  // What this map does not draw opens and keeps no card (Codex review): the
  // card hook knows the user's domains, only this tab knows the filter.
  const withheld = (
    [
      ["rail", railOn],
      ["bus", busOn],
      ["ferry", ferryOn],
      ["rental", rentalOn],
    ] as const
  )
    .filter(([, on]) => !on)
    .map(([key]) => key)
    .join(",");
  const setWithheld = useMapCardSelectionStore((s) => s.setWithheld);
  useEffect(() => {
    setWithheld(withheld ? (withheld.split(",") as DomainKey[]) : []);
  }, [withheld, setWithheld]);
  useEffect(() => () => setWithheld([]), [setWithheld]);
  // The station names of all three ground domains as ONE layer (forgejo#320):
  // one collision pass, so a train station and a bus terminal at the same
  // interchange are decided between, not printed over each other.
  const labelsMode = useMapLabelsModeStore((s) => s.mode);
  const stationLabels = useMemo(
    () =>
      buildStationLabelLayers([rail.stations, bus.stations, ferry.stations], {
        labelsMode,
        idPrefix: "all-transport",
        onGlobe,
      }),
    [rail.stations, bus.stations, ferry.stations, labelsMode, onGlobe]
  );
  // Memoised on the layer lists, so the map's own memo sees a new list only
  // when one of them changed. Names last, above every line.
  const layers = useMemo(
    () => [...rail.layers, ...bus.layers, ...ferry.layers, ...rental.layers, ...stationLabels],
    [rail.layers, bus.layers, ferry.layers, rental.layers, stationLabels]
  );
  const activity = useMemo<ActivityDates[]>(
    () => [
      { domain: "rail", dates: rail.dates },
      { domain: "bus", dates: bus.dates },
      { domain: "ferry", dates: ferry.dates },
      { domain: "rental", dates: rental.dates },
    ],
    [rail.dates, bus.dates, ferry.dates, rental.dates]
  );
  return {
    layers,
    activity,
    legendRows: [...rail.legendRows, ...bus.legendRows, ...ferry.legendRows, ...rental.legendRows],
    undated: rail.undated + bus.undated + ferry.undated + rental.undated,
    status:
      rental.status || bus.status || ferry.status
        ? createElement(Fragment, null, rental.status, bus.status, ferry.status)
        : null,
  };
}
