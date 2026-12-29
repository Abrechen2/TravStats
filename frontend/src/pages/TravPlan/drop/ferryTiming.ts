import type { PlanBooking, PlanStage, PlanState, RouteSchedule } from "../../../lib/api/travplan";
import { addDays } from "../../../shared/time";
import { stationDays, stageBetween } from "../route/routeModel";

export function aboard(booking: PlanBooking, stage: PlanStage): boolean {
  return booking.day && booking.arrivalDay
    ? booking.arrivalDay > booking.day
    : !!booking.overnight || stage.overnight;
}

export type FerryConflict = { place: string; reason: "outside" | "arrival" | "late" | "fixed" };

/**
 * Test the proposed dates against the places, not the old ferry departure.
 * The first fixed night or onward booking absorbs any extra slack. The server
 * remains the authority for exact elapsed time and time zone changes.
 */
export function ferryConflict(
  state: PlanState,
  schedule: RouteSchedule | undefined,
  booking: PlanBooking,
  stage: PlanStage
): FerryConflict | null {
  const origin = state.stations.find((s) => s.id === stage.fromStationId);
  const index = state.stations.findIndex((s) => s.id === stage.toStationId);
  const destination = state.stations[index];
  if (
    !origin ||
    !destination ||
    state.stations[index - 1]?.id !== origin.id ||
    stageBetween(state, origin, destination)?.id !== stage.id
  )
    return { place: booking.title, reason: "fixed" };
  const ready = stationDays(schedule, origin.id).depart;
  const day = booking.day ?? stage.departDay ?? ready;
  if (!day) return null;
  const arrival = booking.arrivalDay ?? (aboard(booking, stage) ? addDays(day, 1) : day);
  if (arrival < day) return { place: destination.title, reason: "arrival" };
  if ((state.startDay && day < state.startDay) || (state.endDay && arrival > state.endDay))
    return { place: destination.title, reason: "outside" };
  if (ready && day < ready) return { place: origin.title, reason: "late" };
  let earliest = arrival;
  for (const stop of state.stations.slice(index)) {
    const night = stop.night;
    const stay =
      night.kind === "booked"
        ? state.bookings.find((b) => b.id === night.bookingId && !b.placeholder)
        : null;
    const fixed = stop.pinnedDay ?? stay?.day;
    if (fixed) return earliest > fixed ? { place: stop.title, reason: "fixed" } : null;
    earliest = addDays(earliest, stop.nights);
    const next = state.stations[state.stations.indexOf(stop) + 1];
    const onward = next && stageBetween(state, stop, next);
    if (!onward) break;
    const ticket = state.bookings.find((b) => b.id === onward.bookingId && !b.placeholder);
    const departure = ticket?.day ?? onward.departDay;
    if (departure) return earliest > departure ? { place: stop.title, reason: "fixed" } : null;
    if (onward.overnight) earliest = addDays(earliest, 1);
  }
  return state.endDay && earliest > state.endDay
    ? { place: destination.title, reason: "outside" }
    : null;
}
