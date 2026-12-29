import { addDays } from "../../../shared/time";
import type {
  PlanBooking,
  PlanItem,
  PlanOperation,
  PlanPlace,
  PlanStage,
  PlanState,
  PlanStation,
  RouteSchedule,
} from "../../../lib/api/travplan";
import { newPlanId } from "../../../lib/travplanId";
import { entryRecord } from "../planContext";
import { isHome, newStage, newStation, stageBetween, stationDays } from "../route/routeModel";

export type JourneyDraft = {
  day: string;
  time: string | null;
  minutes: number | null;
  note: string;
} & (
  | { kind: "stop"; place: PlanPlace; activity: string }
  | { kind: "ferry"; from: PlanPlace; to: PlanPlace; overnight: boolean }
);

type Problem =
  | "onboard"
  | "beforeFerry"
  | "occupied"
  | "late"
  | "samePort"
  | "fixed"
  | "unknown"
  | "duration"
  | "full";
type Result = { error: Problem; ops?: never } | { error?: never; ops: PlanOperation[] };
const upsert = (
  collection: "stages" | "stations" | "bookings" | "items",
  row: object
): PlanOperation => ({ type: "upsert", collection, value: entryRecord(row) });

const samePlace = (a: PlanPlace, b: PlanPlace) =>
  (a.ref?.kind === "port" && b.ref?.kind === "port" && a.ref.id === b.ref.id) ||
  (Math.abs(a.lat - b.lat) < 0.001 && Math.abs(a.lon - b.lon) < 0.001);

function crossing(
  d: Extract<JourneyDraft, { kind: "ferry" }>,
  from: PlanStation,
  to: PlanStation,
  currency: string
) {
  const stage: PlanStage = {
    ...newStage(from.id, to.id),
    mode: "ferry",
    bookingId: newPlanId(),
    overnight: d.overnight,
    departTime: d.time,
    durationMinutes: d.minutes,
    note: d.note,
    metricsSource: d.minutes === null ? null : "user",
  };
  const booking: PlanBooking = {
    id: stage.bookingId!,
    stageId: stage.id,
    kind: "ferry",
    placeholder: true,
    title: (from.title + " → " + to.title).slice(0, 200),
    reference: null,
    provider: "",
    originPlace: from.title,
    place: to.title,
    day: d.day,
    endDay: null,
    time: d.time,
    timezone: from.place.zone,
    arrivalDay: null,
    arrivalTimezone: to.place.zone,
    overnight: d.overnight,
    amount: null,
    paid: 0,
    currency,
    documentIds: [],
    source: "manual",
    details: {},
    estimate: null,
  };
  return [upsert("bookings", booking), upsert("stages", stage)];
}

const minute = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
};

export function excursionBase(state: PlanState, schedule: RouteSchedule | undefined, day: string) {
  return state.stations.find((s) => {
    const { arrive, depart } = stationDays(schedule, s.id);
    return arrive && depart && arrive < day && day < depart;
  });
}

/** A trip from an existing campsite keeps the nights together and belongs to that stay. */
function activityAt(
  state: PlanState,
  d: Extract<JourneyDraft, { kind: "stop" }>,
  stationId: string
) {
  const item: PlanItem = {
    id: newPlanId(),
    title: d.activity.trim() || d.place.name,
    place: d.place.name,
    stationId,
    day: d.day,
    time: d.time,
    timezone: d.place.zone ?? state.timezone,
    duration: d.minutes,
    kind: "activity",
    note: d.note,
    booked: false,
    bookingId: null,
    source: null,
    execution: "unconfirmed",
  };
  return upsert("items", item);
}

/** Split only a flexible drive. Ports have no campsite nights. A night on board belongs to the crossing. */
export function camperJourney(
  state: PlanState,
  schedule: RouteSchedule | undefined,
  d: JourneyDraft
): Result {
  const ferry = d.kind === "ferry";
  const lands = ferry && d.overnight ? addDays(d.day, 1) : d.day;
  if (!state.startDay || !state.endDay || d.day < state.startDay || lands > state.endDay)
    return { error: "late" };
  if (ferry && samePlace(d.from, d.to)) return { error: "samePort" };
  if (ferry && !d.overnight && (!d.minutes || (d.time ? minute(d.time) : 0) + d.minutes >= 1440))
    return { error: "duration" };
  const route = state.stations;
  const base = excursionBase(state, schedule, d.day);
  if (!ferry && base) return { ops: [activityAt(state, d, base.id)] };
  // On the sailing day a stop belongs to the drive TO the port, not to the following day.
  const sea = schedule?.stages.find(
    (r) => r.departDay && r.arriveDay && r.departDay <= d.day && d.day < r.arriveDay
  );
  if (sea && (ferry || sea.departDay !== d.day)) return { error: "onboard" };
  const sailing = sea && state.stages.find((g) => g.id === sea.stageId);
  if (
    sailing?.departTime &&
    d.time &&
    minute(d.time) + (d.minutes ?? 0) >= minute(sailing.departTime)
  )
    return { error: "beforeFerry" };
  let index = 0;
  for (const s of route) {
    if (s.id === sailing?.fromStationId) {
      // A stay at the port itself can host an excursion on departure day.
      if (!ferry && (s.nights || !index)) return { ops: [activityAt(state, d, s.id)] };
      break;
    }
    if (isHome(state, s)) break;
    const { arrive, depart } = stationDays(schedule, s.id);
    if (!arrive || !depart) return { error: "unknown" };
    if (arrive > d.day || (arrive === d.day && depart > d.day)) break;
    if (depart > d.day) return { error: "occupied" };
    index++;
  }
  const prev = route[index - 1],
    next = route[index];
  const old = prev && next ? stageBetween(state, prev, next) : undefined;
  if (
    old &&
    (old.mode !== "drive" || old.bookingId || old.departDay || old.departTime || old.overnight)
  )
    return { error: "fixed" };
  if (next && state.stationLinks.some((l) => l.stationId === next.id)) return { error: "fixed" };
  if (next) {
    const arrival = stationDays(schedule, next.id).arrive;
    if (!arrival || lands > arrival) return { error: "occupied" };
  }
  const previousDay = prev && stationDays(schedule, prev.id).depart;
  const reuse = ferry && prev && samePlace(prev.place, d.from) && previousDay === d.day;
  const first = reuse ? prev : newStation(ferry ? d.from : d.place, 0);
  if (!reuse && (previousDay ?? state.startDay) !== d.day) first.pinnedDay = d.day;
  const last = ferry ? newStation(d.to, 0) : first;
  const added = ferry ? (reuse ? [last] : [first, last]) : [first];
  if (route.length + added.length > 60) return { error: "full" };
  const ops: PlanOperation[] = [];
  if (state.shape !== "route") ops.push({ type: "route_settings", shape: "route" });
  added.forEach((s, i) => {
    ops.push(upsert("stations", s));
    if (next) ops.push({ type: "move_station", id: s.id, toIndex: index + i });
  });
  const drive = (from: PlanStation, to: PlanStation, original?: PlanStage) =>
    upsert("stages", {
      ...newStage(from.id, to.id),
      ...(original ? { id: original.id, note: original.note } : {}),
    });
  if (prev && !reuse) ops.push(drive(prev, first, old));
  if (ferry) ops.push(...crossing(d, first, last, state.currency));
  else ops.push(activityAt(state, d, first.id));
  if (next) ops.push(drive(last, next, reuse ? old : undefined));
  return { ops };
}
