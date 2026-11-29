import { useMemo } from "react";
import { useTimeSliderStore } from "../store/timeSliderStore";
import type { TimeWindow } from "../lib/timeWindow";

/**
 * The window the globe's time slider has set, or `null` while it is off.
 * Filter mode is its [start, end]; live mode is everything up to the cursor.
 * `active` is false on a surface without the slider (the flat map), where a
 * leftover slider state must not hide anything.
 */
export function useGlobeTimeWindow(active: boolean): TimeWindow | null {
  const mode = useTimeSliderStore((s) => s.mode);
  const current = useTimeSliderStore((s) => s.currentDate);
  const start = useTimeSliderStore((s) => s.filterStart);
  const end = useTimeSliderStore((s) => s.filterEnd);
  const currentMs = current?.getTime() ?? null;
  const startMs = start?.getTime() ?? null;
  const endMs = end?.getTime() ?? null;
  return useMemo(() => {
    if (!active) return null;
    if (mode === "live") {
      return currentMs === null ? null : { from: Number.NEGATIVE_INFINITY, to: currentMs };
    }
    if (mode === "filter" && startMs !== null && endMs !== null) {
      return { from: startMs, to: endMs };
    }
    return null;
  }, [active, mode, currentMs, startMs, endMs]);
}
