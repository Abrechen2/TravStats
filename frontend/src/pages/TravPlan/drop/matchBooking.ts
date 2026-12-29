import type {
  PlanBooking,
  PlanStage,
  PlanState,
  PlanStation,
  RouteSchedule,
} from "../../../lib/api/travplan";
import { daysBetween } from "../../../shared/time";
import { isHome, orderedStages, stationDays } from "../route/routeModel";

/** Where a booking can go: the night at a place, or a journey between two places. */
export type DropTarget = { kind: "night"; stationId: string } | { kind: "stage"; stageId: string };
export interface Match {
  target: DropTarget;
  score: number;
}
export type MatchVerdict =
  | { kind: "duplicate"; bookingId: string }
  | { kind: "sure"; match: Match }
  | { kind: "ask"; best: Match; others: Match[] }
  | { kind: "none" };

/*
 * Weights, tuned on the Sicily roadtrip (ferry Genua → Palermo, campsite nights, a hotel near
 * Pompei) and the Kiel → Oslo fixture. The ticket's own date carries most: a booking on the right
 * day at an unnamed place is still a question, the right day at the right place is sure.
 */
const SAME_DAY = 3;
const NEAR_DAY = 1;
const SAME_PLACE = 2;
const SAME_END = 1;
const SAME_MODE = 1;
/** A drop on a row says "this one", but never outweighs the ticket's own date. */
const HINT = 2;
const SURE = 5;
const SURE_LEAD = 2;
const ASK = 2.5;

const LODGING = new Set(["hotel"]);
const MODE_OF: Record<string, PlanStage["mode"]> = {
  ferry: "ferry",
  cruise: "ferry",
  rail: "rail",
  flight: "flight",
};

const fold = (s: string | undefined | null) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\b(?:genua|genoa)\b/g, "genova")
    .trim();
/** "Palermo" in "Porto di Palermo", "Genova" also as "Genua": containment, three letters at least. */
export function samePlace(names: (string | undefined | null)[], station: PlanStation): boolean {
  const own = [fold(station.title), fold(station.place.name)].filter((s) => s.length >= 3);
  return names
    .map(fold)
    .filter((s) => s.length >= 3)
    .some((n) => own.some((o) => n.includes(o) || o.includes(n)));
}

/** Days from b to a. */
const dayGap = (a: string, b: string) => daysBetween(b, a);

/** Is this booking a place to sleep rather than a way to get somewhere? */
export const isLodging = (booking: Pick<PlanBooking, "kind">) => LODGING.has(booking.kind);

/** Manual choices must obey the same protections as automatic suggestions. */
export function targetsFor(state: PlanState, booking: Pick<PlanBooking, "kind">): DropTarget[] {
  const available = (id: string | null) =>
    id === null ||
    state.bookings.some((b) => b.id === id && b.placeholder && b.kind === booking.kind);
  if (isLodging(booking))
    return state.stations
      .filter(
        (s) =>
          s.nights > 0 &&
          !isHome(state, s) &&
          (s.night.kind !== "booked" || available(s.night.bookingId))
      )
      .map((s) => ({ kind: "night", stationId: s.id }));
  return orderedStages(state)
    .filter(
      (g) =>
        available(g.bookingId) &&
        (g.mode === "ferry" ? MODE_OF[booking.kind] === "ferry" : booking.kind !== "ferry")
    )
    .map((g) => ({ kind: "stage", stageId: g.id }));
}

function nightScore(
  schedule: RouteSchedule | undefined,
  booking: PlanBooking,
  station: PlanStation
): number | null {
  const { arrive, depart } = stationDays(schedule, station.id);
  let score = 0;
  if (booking.day && arrive) {
    if (booking.day === arrive) score += SAME_DAY;
    else if (depart && booking.day > arrive && booking.day < depart) score += NEAR_DAY;
    else if (Math.abs(dayGap(booking.day, arrive)) === 1) score += NEAR_DAY;
    else return null;
  }
  if (samePlace([booking.place, booking.city, booking.title], station)) score += SAME_PLACE;
  if (booking.endDay && depart && booking.endDay === depart) score += SAME_END;
  return score;
}

function stageScore(
  state: PlanState,
  schedule: RouteSchedule | undefined,
  booking: PlanBooking,
  stage: PlanStage
): number | null {
  const from = state.stations.find((s) => s.id === stage.fromStationId),
    to = state.stations.find((s) => s.id === stage.toStationId);
  if (!from || !to) return null;
  const departs =
    stage.departDay ??
    schedule?.stages.find((s) => s.stageId === stage.id)?.departDay ??
    stationDays(schedule, from.id).depart;
  let score = 0;
  if (booking.day && departs) {
    const gap = Math.abs(dayGap(booking.day, departs));
    if (gap === 0) score += SAME_DAY;
    else if (gap === 1) score += NEAR_DAY;
    else return null;
  }
  if (samePlace([booking.originPlace], from)) score += SAME_PLACE;
  if (samePlace([booking.place, booking.city], to)) score += SAME_PLACE;
  if (MODE_OF[booking.kind] && MODE_OF[booking.kind] === stage.mode) score += SAME_MODE;
  return score;
}

const sameTarget = (a: DropTarget, b: DropTarget | null | undefined) =>
  !!b &&
  a.kind === b.kind &&
  (a.kind === "night"
    ? a.stationId === (b as { stationId: string }).stationId
    : a.stageId === (b as { stageId: string }).stageId);

/**
 * Which night or journey a read booking belongs to (spec 2026-11-28 §4.5). A booking already in
 * the plan under the same reference is a duplicate; otherwise every row of its kind is scored and
 * the verdict says whether to assign, ask or offer to keep it unassigned.
 */
export function matchBooking(
  state: PlanState,
  schedule: RouteSchedule | undefined,
  booking: PlanBooking,
  hint?: DropTarget | null
): MatchVerdict {
  // The same ticket read again, as the server sees it: a return leg shares the reference but
  // not its day and ports, and is a booking of its own.
  const ref = booking.reference?.trim().toUpperCase();
  const twin =
    ref &&
    state.bookings.find(
      (b) =>
        !b.placeholder &&
        b.kind === booking.kind &&
        b.reference?.trim().toUpperCase() === ref &&
        b.day === booking.day &&
        (b.originPlace ?? "") === (booking.originPlace ?? "") &&
        b.place === booking.place
    );
  if (twin) return { kind: "duplicate", bookingId: twin.id };
  const matches = targetsFor(state, booking)
    .map((target): Match | null => {
      const base =
        target.kind === "night"
          ? nightScore(
              schedule,
              booking,
              state.stations.find((s) => s.id === target.stationId)!
            )
          : stageScore(
              state,
              schedule,
              booking,
              state.stages.find((g) => g.id === target.stageId)!
            );
      if (base === null) return null;
      return { target, score: base + (sameTarget(target, hint) ? HINT : 0) };
    })
    .filter((m): m is Match => m !== null && m.score > 0)
    .sort((a, b) => b.score - a.score);
  const [best, next] = matches;
  if (!best || best.score < ASK) return { kind: "none" };
  // A ferry can move several nights. Always preview the change, even on a perfect match.
  if (
    booking.kind !== "ferry" &&
    best.score >= SURE &&
    (!next || best.score - next.score >= SURE_LEAD)
  )
    return { kind: "sure", match: best };
  return { kind: "ask", best, others: matches.slice(1).filter((m) => m.score >= ASK) };
}

/** The last day of a booked stay, when the booking says how long it is. */
export const bookedNights = (booking: Pick<PlanBooking, "day" | "endDay">) =>
  booking.day && booking.endDay && booking.endDay > booking.day
    ? dayGap(booking.endDay, booking.day)
    : null;
