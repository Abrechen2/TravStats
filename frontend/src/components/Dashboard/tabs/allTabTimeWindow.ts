import { useMemo } from "react";
import type { JSX } from "react";
import { intervalOverlapsRange } from "../../../store/dashboardFilterStore";
import type { LegendRowFn } from "./allTabLegendRows";
import type { Lodging } from "../../../types/lodging";
import type { Place } from "../../../types/place";
import type { TourSummary } from "../../../lib/api/tourIndex";
import { classifyVisit } from "../../../shared/placeCounting";
import { partitionByWindow, type DatedRange, type TimeWindow } from "../../../lib/timeWindow";

/** Check-in/out of every stay: a lodging shows while any stay overlaps the window. */
export const lodgingRanges = (l: Lodging): DatedRange[] =>
  (l.stays ?? []).map((s) => [s.checkIn, s.checkOut] as const);

/** Each visit actually made, by its visit date (a planned visit has no day on the map). */
export const placeRanges = (p: Place): DatedRange[] =>
  (p.visits ?? []).filter((v) => classifyVisit(v) === "visited").map((v) => [v.visitedAt] as const);

export const tourRanges = (t: Pick<TourSummary, "startDate" | "endDate">): DatedRange[] => [
  [t.startDate, t.endDate],
];

export interface WindowedMapData<G extends { routeId: string }> {
  lodgings: Lodging[];
  places: Place[];
  tours: TourSummary[];
  geometries: G[];
  /** Entries hidden for lack of a date while the window is active. */
  undated: number;
}

/**
 * What the "Alle" map DRAWS once the globe's time window is applied — the lists
 * the activity histogram counts stay the unwindowed ones, or the slider's own
 * range would shrink to the window it is setting.
 */
export function useWindowedMapData<G extends { routeId: string }>(
  window: TimeWindow | null,
  lodgings: readonly Lodging[],
  places: readonly Place[],
  tours: readonly TourSummary[],
  geometries: readonly G[]
): WindowedMapData<G> {
  return useMemo(() => {
    const l = partitionByWindow(lodgings, window, lodgingRanges);
    const p = partitionByWindow(places, window, placeRanges);
    const t = partitionByWindow(tours, window, tourRanges);
    const ids = new Set(t.shown.map((x) => x.id));
    return {
      lodgings: l.shown,
      places: p.shown,
      tours: t.shown,
      geometries: window ? geometries.filter((g) => ids.has(g.routeId)) : geometries.slice(),
      undated: l.undated + p.undated + t.undated,
    };
  }, [window, lodgings, places, tours, geometries]);
}

/** The year/range filter (`from`/`to` ISO days): a lodging stays while ANY dated stay overlaps it. */
export function filterLodgingsByRange(
  lodgings: readonly Lodging[],
  from: string | null,
  to: string | null
): Lodging[] {
  if (!from && !to) return lodgings.slice();
  return lodgings.filter((lodging) =>
    // An undated stay overlaps no range: it is not known which days it
    // occupied. It reappears the moment the time filter is cleared.
    lodging.stays.some(
      (stay) =>
        stay.checkIn !== null &&
        stay.checkOut !== null &&
        intervalOverlapsRange(stay.checkIn, stay.checkOut, from, to)
    )
  );
}

/** The same range filter by VISIT date; a place whose visits carry no date steps aside. */
export function filterPlacesByVisitRange(
  places: readonly Place[],
  from: string | null,
  to: string | null
): Place[] {
  if (!from && !to) return places.slice();
  return places.filter((place) =>
    place.visits.some(
      (visit) =>
        visit.visitedAt !== null &&
        classifyVisit(visit) === "visited" &&
        intervalOverlapsRange(visit.visitedAt, visit.visitedAt, from, to)
    )
  );
}

/** The legend's one short line, present only when something is hidden for want of a date. */
export function undatedHiddenRows(
  count: number,
  t: (key: string, opts?: Record<string, unknown>) => string,
  row: LegendRowFn
): JSX.Element[] {
  return count > 0
    ? [row("transparent", t("dashboard:legend.undatedHidden", { count }), "undated-hidden")]
    : [];
}
