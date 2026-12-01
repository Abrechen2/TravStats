/** The kind of trip a plan is: it decides the first night's default and what the planner offers. */
import type { PlanNight, PlanState } from "../../../lib/api/travplan";

export type TripType = NonNullable<PlanState["tripType"]>;
export const TRIP_TYPES: TripType[] = ["motorhome", "flight_hotel", "cruise", "other"];

/**
 * The stored type; a plan from before the field existed reads null (or nothing at all from an
 * older server), and its type is read from what it holds instead.
 */
export function effectiveTripType(state: PlanState): TripType {
  if (state.tripType) return state.tripType;
  if (state.vehicle) return "motorhome";
  if (state.stations[0]?.night.kind === "onboard") return "cruise";
  if (
    state.stages.some((g) => g.mode === "flight") ||
    state.bookings.some((b) => b.kind === "hotel")
  )
    return "flight_hotel";
  return "other";
}

const FIRST_NIGHT: Record<TripType, PlanNight["kind"]> = {
  motorhome: "pitch",
  flight_hotel: "idea",
  cruise: "onboard",
  other: "spontaneous",
};

export const firstNightKind = (type: TripType): PlanNight["kind"] => FIRST_NIGHT[type];
