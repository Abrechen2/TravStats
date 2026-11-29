import type {
  PlanBooking,
  PlanOperation,
  PlanStage,
  PlanState,
  PlanStation,
  RouteSchedule,
} from "../../../lib/api/travplan";
import { addDays } from "../../../shared/time";
import { entryRecord } from "../planContext";
import { stationDays } from "../route/routeModel";
import { bookedNights, type DropTarget } from "./matchBooking";

/** What to write, how to take it back, and why nothing is written when a fixed place is in the way. */
export interface Step {
  ops: PlanOperation[];
  undo: PlanOperation[];
  /** The title of the fixed place the booking would run into; `ops` is then empty. */
  conflict: string | null;
}

const MODE_OF: Partial<Record<PlanBooking["kind"], PlanStage["mode"]>> = {
  ferry: "ferry",
  cruise: "ferry",
  rail: "rail",
  flight: "flight",
};

const upsert = (collection: "bookings" | "stations" | "stages", row: object): PlanOperation => ({
  type: "upsert",
  collection,
  value: entryRecord(row),
});

/** The placeholder a row holds, if any: an imported booking takes its place and keeps its id. */
function heldPlaceholder(state: PlanState, bookingId: string | null) {
  return state.bookings.find((b) => b.id === bookingId && b.placeholder) ?? null;
}

/**
 * Writes the booking (into the placeholder when there is one) and returns its id and inverse. The
 * plan never deletes a booking (the server refuses it), so a new booking's inverse is to keep it
 * unlinked; an existing one's inverse is its previous record.
 */
function writeBooking(state: PlanState, booking: PlanBooking, holder: string | null) {
  const placeholder = heldPlaceholder(state, holder);
  const value = { ...booking, placeholder: false };
  if (placeholder)
    return {
      id: placeholder.id,
      op: {
        type: "replace_placeholder",
        placeholderId: placeholder.id,
        value: entryRecord(value),
      } as PlanOperation,
      undo: upsert("bookings", placeholder),
    };
  const before = state.bookings.find((b) => b.id === booking.id);
  return {
    id: booking.id,
    op: upsert("bookings", value),
    undo: upsert("bookings", before ?? { ...value, stageId: null }),
  };
}

const fixed = (state: PlanState, s: PlanStation) =>
  s.pinnedDay !== null ||
  (s.night.kind === "booked" &&
    state.bookings.some((b) => b.id === (s.night as { bookingId: string }).bookingId));

/**
 * The first fixed place after `index` that a stay leaving on `departs` would run into: the flexible
 * places between move along with their nights, a booked or pinned one never moves (spec §7.4).
 */
function blocker(
  state: PlanState,
  schedule: RouteSchedule | undefined,
  index: number,
  departs: string
): PlanStation | null {
  let day = departs;
  for (const s of state.stations.slice(index + 1)) {
    // An overnight crossing arrives a day after it leaves.
    if (state.stages.some((g) => g.toStationId === s.id && g.overnight)) day = addDays(day, 1);
    if (fixed(state, s)) {
      const due = s.pinnedDay ?? stationDays(schedule, s.id).arrive;
      return due && day > due ? s : null;
    }
    day = addDays(day, s.nights);
  }
  return null;
}

function toNight(
  state: PlanState,
  schedule: RouteSchedule | undefined,
  booking: PlanBooking,
  stationId: string
): Step {
  const index = state.stations.findIndex((s) => s.id === stationId),
    station = state.stations[index];
  const holder = station.night.kind === "booked" ? station.night.bookingId : null,
    arrive = stationDays(schedule, station.id).arrive,
    nights = bookedNights(booking) ?? station.nights,
    from = booking.day ?? arrive;
  const inWay = from ? blocker(state, schedule, index, addDays(from, nights)) : null;
  if (inWay) return { ops: [], undo: [], conflict: inWay.title };
  const written = writeBooking(state, { ...booking, stageId: null }, holder);
  const placed: PlanStation = {
    ...station,
    nights,
    // The ticket's date wins and holds: a booked stay is pinned to its check-in, so a change to
    // an earlier place never moves it off the dates it is paid for.
    pinnedDay: booking.day ?? station.pinnedDay,
    night: { kind: "booked", bookingId: written.id },
  };
  return {
    ops: [written.op, upsert("stations", placed)],
    undo: [upsert("stations", station), written.undo],
    conflict: null,
  };
}

function toStage(state: PlanState, booking: PlanBooking, stageId: string): Step {
  const stage = state.stages.find((g) => g.id === stageId)!;
  const written = writeBooking(state, { ...booking, stageId }, stage.bookingId);
  const linked: PlanStage = {
    ...stage,
    bookingId: written.id,
    mode: MODE_OF[booking.kind] ?? stage.mode,
    departDay: booking.day ?? stage.departDay,
    departTime: booking.time ?? stage.departTime,
    overnight:
      !!(booking.day && booking.arrivalDay && booking.arrivalDay > booking.day) || stage.overnight,
  };
  return {
    ops: [written.op, upsert("stages", linked)],
    undo: [upsert("stages", stage), written.undo],
    conflict: null,
  };
}

/** Puts a read booking on a night or a journey (spec 2026-11-28 §4.5, §7.4). */
export function assignBooking(
  state: PlanState,
  schedule: RouteSchedule | undefined,
  booking: PlanBooking,
  target: DropTarget
): Step {
  return target.kind === "night"
    ? toNight(state, schedule, booking, target.stationId)
    : toStage(state, booking, target.stageId);
}

/**
 * A booking the plan already has, read again: its facts are updated, its links kept, and the night
 * or journey it is on follows its new dates.
 */
export function updateBooking(
  state: PlanState,
  schedule: RouteSchedule | undefined,
  twinId: string,
  booking: PlanBooking
): Step {
  const twin = state.bookings.find((b) => b.id === twinId)!;
  const value: PlanBooking = {
    ...booking,
    id: twin.id,
    stageId: twin.stageId,
    documentIds: [...new Set([...twin.documentIds, ...booking.documentIds])],
  };
  const night = state.stations.find(
    (s) => s.night.kind === "booked" && s.night.bookingId === twin.id
  );
  if (night) return toNight(state, schedule, value, night.id);
  const stage = state.stages.find((g) => g.bookingId === twin.id);
  if (stage) return toStage(state, value, stage.id);
  return { ops: [upsert("bookings", value)], undo: [upsert("bookings", twin)], conflict: null };
}

/** Keeps a booking without putting it on a row; nothing to take back, bookings stay. */
export function keepBooking(booking: PlanBooking): Step {
  return { ops: [upsert("bookings", booking)], undo: [], conflict: null };
}
