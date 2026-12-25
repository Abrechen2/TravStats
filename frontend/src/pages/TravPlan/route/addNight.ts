/** Pure planning of "we sleep here from this day". No React, no network. */
import { addDays, daysBetween } from "../../../shared/time";
import type {
  PlanNight,
  PlanOperation,
  PlanPlace,
  PlanState,
  PlanStation,
  RouteSchedule,
} from "../../../lib/api/travplan";
import { entryRecord } from "../planContext";
import { insertStop } from "./insertStop";
import { isHome, newStage, newStation, stageBetween } from "./routeModel";

const nightOf = (kind: PlanNight["kind"]): PlanNight =>
  kind === "idea" ? { kind: "idea", candidates: [] } : ({ kind } as PlanNight);

/**
 * The writes that put a night at `place` starting on `day`. The place goes after the last one
 * that arrives by that day, so the route stays in date order. Its dates follow the nights before
 * it; only when those end earlier than `day` is it pinned there, and the days between stay open
 * (spec 2026-11-28 §7.1). Its nights never run past the trip's last day.
 */
export function addNightOps(
  state: PlanState,
  schedule: RouteSchedule | undefined,
  day: string,
  place: PlanPlace,
  nights: number,
  kind: PlanNight["kind"],
  lastDay: string
): PlanOperation[] {
  const room = Math.max(1, daysBetween(day, lastDay) ?? nights),
    rows = schedule?.stations ?? [];
  const shape = (station: PlanStation, pinned: boolean): PlanStation => ({
    ...station,
    nights: Math.min(Math.max(1, nights), room),
    night: nightOf(kind),
    pinnedDay: pinned ? day : null,
  });
  const upsert = (station: PlanStation): PlanOperation => ({
    type: "upsert",
    collection: "stations",
    value: entryRecord(station),
  });

  if (!state.stations.length) {
    const lead: PlanOperation[] =
      state.shape === "route" ? [] : [{ type: "route_settings", shape: "route" }];
    return [...lead, upsert(shape(newStation(place, 1), day !== state.startDay))];
  }

  let index = -1;
  state.stations.forEach((s, i) => {
    const arrive = rows.find((r) => r.stationId === s.id)?.arriveDay;
    if (arrive && arrive <= day) index = i;
  });

  // The way home stays last: a night "after" it goes in before it.
  if (index === state.stations.length - 1 && isHome(state, state.stations[index])) index -= 1;
  if (index < 0) {
    const stop = shape(newStation(place, 1), true);
    return [
      upsert(stop),
      { type: "move_station", id: stop.id, toIndex: 0 },
      {
        type: "upsert",
        collection: "stages",
        value: entryRecord(newStage(stop.id, state.stations[0].id)),
      },
    ];
  }

  // A campsite night at a port already on this day's route should not
  // create a drive from the port to itself. Keep both incoming and outgoing IDs.
  const current = state.stations[index];
  const onward =
    state.stations[index + 1] && stageBetween(state, current, state.stations[index + 1]);
  if (
    index > 0 &&
    current.nights === 0 &&
    current.night.kind === "spontaneous" &&
    rows.some((r) => r.stationId === current.id && r.arriveDay === day) &&
    current.place.lat === place.lat &&
    current.place.lon === place.lon &&
    (!onward ||
      (onward.mode === "drive" && !onward.bookingId && !onward.departDay && !onward.departTime)) &&
    !state.stationLinks.some((l) => l.stationId === current.id)
  )
    return [upsert(shape(current, !!current.pinnedDay))];

  const departs = rows.find((r) => r.stationId === state.stations[index].id)?.departDay ?? null,
    pinned = departs === null || departs < day,
    operations = insertStop(state, index, place);
  // insertStop writes the new station first; it is replaced by the one with this night's facts.
  const first = operations[0] as Extract<PlanOperation, { type: "upsert" }>,
    stop = first.value as unknown as PlanStation;
  const placed = shape(stop, pinned),
    next = state.stations[index + 1],
    // The gap before the next place is now filled: its pin no longer holds anything apart, and it
    // follows the nights again (§7.1). The way home and a booked night keep theirs.
    release =
      next &&
      next.pinnedDay &&
      !isHome(state, next) &&
      next.night.kind !== "booked" &&
      addDays(day, placed.nights) === next.pinnedDay
        ? [upsert({ ...next, pinnedDay: null })]
        : [];
  return [upsert(placed), ...operations.slice(1), ...release];
}
