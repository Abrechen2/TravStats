import { routeLegs } from "./routeSchedule";
import type { PlanState } from "./types";

/** Reordering a plan may leave an older leg pointing at the same port.
 * Only the crossing used by the current schedule can become a logbook row.
 * Imported logbook sources already have one and never belong in created[]. */
export function newArrivingFerry(state: PlanState, stationId: string) {
  const index = state.stations.findIndex((s) => s.id === stationId);
  if (index < 1) return null;
  const stage = routeLegs(state.stations, state.stages)[index - 1];
  if (!stage || stage.mode !== "ferry") return null;
  const booking = state.bookings.find((b) => b.id === stage.bookingId);
  if (
    !booking ||
    booking.kind !== "ferry" ||
    booking.placeholder ||
    booking.actualBookingId ||
    booking.source === "existing"
  )
    return null;
  if (
    state.items.some(
      (i) =>
        i.bookingId === booking.id &&
        (i.source || i.execution === "skipped" || i.execution === "cancelled")
    )
  )
    return null;
  return { stage, booking, from: state.stations[index - 1] };
}
