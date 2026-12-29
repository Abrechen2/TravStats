import { daysBetween } from "../../shared/time/localDate";
import { addDays, scheduleRoute } from "./routeSchedule";
import { bookingDuration } from "./temporal";
import type { PlanItem, PlanState } from "./types";

const flexibleStop = (item: PlanItem) =>
  item.kind === "activity" &&
  item.stationId &&
  item.day &&
  !item.booked &&
  !item.bookingId &&
  !item.source &&
  item.execution === "unconfirmed";

/**
 * Applies to the transaction's private copy. Only a date that followed the
 * original schedule travels with it. An explicit date edit in the same batch,
 * a missing connection, a fixed ticket and an actual visit all take precedence.
 */
export function followRouteDates(before: PlanState, next: PlanState): void {
  if (before.shape !== "route" || next.shape !== "route") return;
  const ferries = next.bookings.filter(
    (b) =>
      b.kind === "ferry" && b.placeholder && b.day && !b.actualBookingId && b.source !== "existing"
  );
  const stops = next.items.filter(flexibleStop);
  if (!ferries.length && !stops.length) return;
  const old = scheduleRoute(before);
  const current = scheduleRoute(next);
  for (const ticket of ferries) {
    const leg = next.stages.find(
      (g) =>
        g.mode === "ferry" && (g.bookingId ? g.bookingId === ticket.id : g.id === ticket.stageId)
    );
    if (!leg) continue;
    const was = old.stages.find((s) => s.stageId === leg.id)?.departDay;
    const now = current.stages.find((s) => s.stageId === leg.id)?.departDay;
    if (!was || !now || was === now || ticket.day !== was) continue;
    const previous = before.bookings.find((b) => b.id === ticket.id);
    if (
      !previous?.placeholder ||
      previous.day !== was ||
      (previous.arrivalDay ?? null) !== (ticket.arrivalDay ?? null) ||
      previous.endDay !== ticket.endDay
    )
      continue;
    const items = next.items.filter((i) => i.bookingId === ticket.id);
    if (items.some((i) => i.source || i.execution !== "unconfirmed" || i.day !== was)) continue;
    const offset = daysBetween(was, now);
    ticket.day = now;
    if (ticket.arrivalDay) ticket.arrivalDay = addDays(ticket.arrivalDay, offset);
    if (ticket.endDay) ticket.endDay = addDays(ticket.endDay, offset);
    for (const item of items) {
      item.day = now;
      item.duration = bookingDuration(ticket);
    }
  }
  for (const item of stops) {
    const id = item.stationId;
    if (
      before.stations.find((s) => s.id === id)?.nights !== 0 ||
      next.stations.find((s) => s.id === id)?.nights !== 0 ||
      next.stationLinks.some((link) => link.stationId === id)
    )
      continue;
    const was = old.stations.find((s) => s.stationId === id)?.arriveDay;
    const now = current.stations.find((s) => s.stationId === id)?.arriveDay;
    if (!was || !now || was === now || item.day !== was) continue;
    const original = before.items.find((i) => i.id === item.id);
    if (original && flexibleStop(original) && original.stationId === id && original.day === was)
      item.day = now;
  }
}
