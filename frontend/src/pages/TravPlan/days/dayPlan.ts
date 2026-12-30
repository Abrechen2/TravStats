/** Pure builder of the day plan: one row per calendar day of the trip. No React, no network. */
import type {
  PlanBooking,
  PlanItem,
  PlanStage,
  PlanState,
  PlanStation,
  PlanTask,
  RouteSchedule,
} from "../../../lib/api/travplan";
import { addDays } from "../../../shared/time";
import { isHome, orderedStages } from "../route/routeModel";

export interface DayLeg {
  stage: PlanStage;
  from: PlanStation;
  to: PlanStation;
}

export interface DayRow {
  day: string;
  /** Where the night after this day is spent; null when the day is unknown or there is none. */
  night: PlanStation | null;
  /** Stations reached on this day. */
  arrivals: PlanStation[];
  legs: DayLeg[];
  /** The overnight crossing the night after this day is spent on, when there is no station night. */
  aboard: DayLeg | null;
  /** On board from morning to night: the crossing left before this day and arrives after it. */
  seaDay: boolean;
  bookedNight: PlanBooking | null;
  needsNight: boolean;
  items: PlanItem[];
  /** Bookings on this day that no stage carries (a stage's booking shows with its leg). */
  bookings: PlanBooking[];
  tasks: PlanTask[];
  free: boolean;
}

export interface DayPlan {
  days: DayRow[];
  /** Stations the schedule cannot place yet, in route order. */
  undated: PlanStation[];
}

/**
 * The day a journey is travelled. Normally the day it leaves; a journey to a place pinned to a
 * later day (a gap before it, or the way home on the last day) is travelled when it arrives, not
 * the day the last night before it ended.
 */
function travelDay(stage: PlanStage, to: PlanStation, departs: string | null): string | null {
  // A journey with its own date or booking is travelled when it says.
  if (!departs || !to.pinnedDay || stage.departDay || stage.bookingId) return departs;
  const latest = stage.overnight ? addDays(to.pinnedDay, -1) : to.pinnedDay;
  return latest > departs ? latest : departs;
}

const isActive = (i: PlanItem) => i.execution !== "cancelled" && i.execution !== "skipped";
const byTime = (a: PlanItem, b: PlanItem) => (a.time ?? "99").localeCompare(b.time ?? "99");

/**
 * Every day of the trip with what happens on it. A day the schedule cannot place stays
 * without a night rather than borrowing the previous one, so "where do we sleep?" is never
 * answered with a guess; the stations behind it are listed as undated.
 */
export function buildDayPlan(
  state: PlanState,
  schedule: RouteSchedule | undefined,
  days: string[]
): DayPlan {
  const station = new Map(state.stations.map((s) => [s.id, s]));
  const rows = schedule?.stations ?? [];
  const active = orderedStages(state);
  const stageRows = schedule?.stages ?? [];
  // A booking a stage or an entry carries shows there; one whose entry was skipped or cancelled
  // stays out with it rather than coming back as a loose booking.
  const carried = new Set(
    [...active.map((g) => g.bookingId), ...state.items.map((i) => i.bookingId)].filter(Boolean)
  );
  // Same active entries and half-open stays as the server's nightGap check.
  const bookingIds = new Set(state.items.filter(isActive).map((i) => i.bookingId));
  const stays = state.bookings.filter(
    (b) => bookingIds.has(b.id) && (b.kind === "hotel" || b.kind === "cruise" || b.overnight)
  );
  const crossingTickets = new Set(
    active
      .filter(
        (g) =>
          g.mode === "ferry" &&
          g.bookingId &&
          stageRows.some((row) => row.stageId === g.id && row.departDay)
      )
      .map((g) => g.bookingId)
  );
  const nightAt = (day: string) => {
    const row = rows.find(
      (r) => r.arriveDay !== null && r.departDay !== null && r.arriveDay <= day && day < r.departDay
    );
    return row ? (station.get(row.stationId) ?? null) : null;
  };
  const legsOn = (day: string): DayLeg[] =>
    active.flatMap((stage) => {
      const from = station.get(stage.fromStationId),
        to = station.get(stage.toStationId),
        departs = stageRows.find((r) => r.stageId === stage.id)?.departDay ?? null;
      return from && to && travelDay(stage, to, departs) === day ? [{ stage, from, to }] : [];
    });
  // A crossing holds every night from the day it is travelled (see travelDay) until the place it
  // reaches takes over, not only the first.
  const aboardOn = (day: string): { leg: DayLeg; sea: boolean } | null => {
    for (const stage of active) {
      if (!stage.overnight) continue;
      const r = stageRows.find((x) => x.stageId === stage.id),
        from = station.get(stage.fromStationId),
        to = station.get(stage.toStationId);
      if (!r?.departDay || !from || !to) continue;
      const leaves = travelDay(stage, to, r.departDay)!,
        reached = r.arriveDay ?? rows.find((x) => x.stationId === to.id)?.arriveDay,
        lands = reached && reached > leaves ? reached : addDays(leaves, 1);
      if (leaves <= day && day < lands) return { leg: { stage, from, to }, sea: leaves < day };
    }
    return null;
  };
  const placed = new Set(rows.filter((r) => r.arriveDay !== null).map((r) => r.stationId));
  return {
    days: days.map((day) => {
      const night = nightAt(day),
        crossing = night ? null : aboardOn(day),
        bookedNight =
          stays.find((b) => b.day && b.endDay && b.day <= day && day < b.endDay) ?? null;
      return {
        day,
        night,
        bookedNight,
        needsNight:
          !night &&
          !crossing &&
          !bookedNight &&
          !state.openNights.includes(day) &&
          day !== days[days.length - 1],
        aboard: crossing?.leg ?? null,
        seaDay: crossing?.sea ?? false,
        arrivals: rows
          .filter((r) => r.arriveDay === day)
          .flatMap((r) => station.get(r.stationId) ?? [])
          // The start is not "reached" on the first day; it is where the trip begins.
          .filter((s) => s.id !== state.stations[0]?.id),
        legs: legsOn(day),
        items: state.items
          .filter(
            (i) =>
              i.day === day && isActive(i) && !(i.bookingId && crossingTickets.has(i.bookingId))
          )
          .sort(byTime),
        bookings: state.bookings.filter((b) => b.day === day && !carried.has(b.id)),
        // Done tasks stay on their day, ticked, so a tick can be taken back where it was made.
        tasks: state.tasks.filter((t) => t.due === day),
        free: state.freeDays.includes(day),
      };
    }),
    undated:
      state.shape === "route"
        ? state.stations.filter(
            (s) =>
              !placed.has(s.id) &&
              !(isHome(state, s) && !state.stages.some((g) => g.toStationId === s.id))
          )
        : [],
  };
}

/**
 * The port a cruise day is spent in (spec 2026-11-28 §4.6): where the ship arrives, else where it
 * lies overnight, else where it leaves from. A sea day has none.
 */
export function cruisePort(row: DayRow): PlanStation | null {
  if (row.seaDay) return null;
  return row.arrivals[0] ?? row.night ?? row.legs[0]?.from ?? null;
}
