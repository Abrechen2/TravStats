/** "Neu anlegen": a booking no part of the plan fits becomes its own night. No React, no network. */
import type {
  PlanBooking,
  PlanPlace,
  PlanState,
  PlanStation,
  RouteSchedule,
} from "../../../lib/api/travplan";
import { addDays, daysBetween } from "../../../shared/time";
import { entryRecord } from "../planContext";
import { addNightOps } from "../route/addNight";
import type { Step } from "./assignBooking";
import { isLodging } from "./matchBooking";

/** Only a dated stay can become a night on its own: a journey needs places on both ends. */
export const canCreateNight = (booking: PlanBooking) => isLodging(booking) && !!booking.day;

/** Why a stay cannot become a night as booked: it outlasts the trip, or a fixed night is in the way. */
export type CreateRefusal =
  { refused: "pastEnd"; lastDay: string } | { refused: "taken"; place: string };

/**
 * The fixed night (pinned or booked) whose dates overlap [day, end): it does not move, so a new
 * booked night there would be a second bed for the same night (spec §7.4).
 */
function takenBy(
  state: PlanState,
  schedule: RouteSchedule | undefined,
  day: string,
  end: string
): PlanStation | null {
  const rows = schedule?.stations ?? [];
  return (
    state.stations.find((s) => {
      if (s.pinnedDay === null && s.night.kind !== "booked") return false;
      const r = rows.find((x) => x.stationId === s.id);
      return !!r?.arriveDay && !!r.departDay && r.arriveDay < end && day < r.departDay;
    }) ?? null
  );
}

/**
 * The booking, then a booked night at `place` from its first day for as many nights as it runs
 * (one when it names no end), pinned to that day because a booking does not move (spec §4.5).
 * The inverse is left to the server's undo of the whole step: a booking cannot be removed.
 */
export function createNight(
  state: PlanState,
  schedule: RouteSchedule | undefined,
  booking: PlanBooking,
  place: PlanPlace,
  lastDay: string
): Step | CreateRefusal {
  const day = booking.day!,
    nights = Math.max(1, (booking.endDay && daysBetween(day, booking.endDay)) || 1),
    end = addDays(day, nights);
  // The route would end the stay early while the booking keeps its checkout: say so instead.
  if (end > lastDay) return { refused: "pastEnd", lastDay };
  const taken = takenBy(state, schedule, day, end);
  if (taken) return { refused: "taken", place: taken.title };
  const ops = addNightOps(state, schedule, day, place, nights, "spontaneous", lastDay);
  const at = ops.findIndex((op) => op.type === "upsert" && op.collection === "stations");
  const station = (ops[at] as { value: unknown }).value as PlanStation;
  const booked: PlanStation = {
    ...station,
    pinnedDay: day,
    night: { kind: "booked", bookingId: booking.id },
  };
  return {
    ops: [
      {
        type: "upsert",
        collection: "bookings",
        value: entryRecord({ ...booking, placeholder: false, stageId: null }),
      },
      ...ops.map((op, i) =>
        i === at
          ? { type: "upsert" as const, collection: "stations" as const, value: entryRecord(booked) }
          : op
      ),
    ],
    undo: [],
    conflict: null,
  };
}
