/**
 * Where a flight is on its way, right now — the server's answer, so no client derives one from
 * dates (spec 2026-12-06-app-follows-server, S1). Pure: instants in, a phase out, the clock is
 * injected by the caller (`shared/time/clock.ts`).
 *
 * | phase       | means                                                                    |
 * | ----------- | ------------------------------------------------------------------------ |
 * | `cancelled` | the flight's status is cancelled (wins over every instant)               |
 * | `scheduled` | departure is more than TO_AIRPORT_WINDOW_MS ahead                         |
 * | `toAirport` | departure is at most TO_AIRPORT_WINDOW_MS but more than BOARDING_WINDOW_MS ahead: the traveller is on the way to the airport |
 * | `boarding`  | departure is at most BOARDING_WINDOW_MS ahead (a window, not a gate event)|
 * | `airborne`  | departed (wheels-up if reported, else scheduled) and not yet landed       |
 * | `landed`    | arrived (runway/on-block if reported, else scheduled) at or before now    |
 *
 * `null` = cannot be derived: no usable departure instant (a date-only flight), or departed with no
 * arrival instant to end the flight by — a null, never a guess that it is still in the air.
 */
export const FLIGHT_PHASES = [
  "scheduled",
  "toAirport",
  "boarding",
  "airborne",
  "landed",
  "cancelled",
] as const;
export type FlightPhase = (typeof FLIGHT_PHASES)[number];

/** How long before departure a flight reads as `boarding`. */
export const BOARDING_WINDOW_MS = 45 * 60_000;
/** How long before departure a flight reads as `toAirport` (until boarding takes over). */
export const TO_AIRPORT_WINDOW_MS = 3 * 60 * 60_000;

export interface FlightPhaseInput {
  status: string;
  /** Scheduled departure / arrival instants (`times.departure.utc` …); null when only a day is known. */
  departureAt: string | null;
  arrivalAt: string | null;
  /** Reported wheels-up / wheels-down; they win over the schedule once present. */
  runwayDepartureAt?: string | null;
  runwayArrivalAt?: string | null;
  actualArrivalAt?: string | null;
}

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

export function flightPhase(input: FlightPhaseInput, nowMs: number): FlightPhase | null {
  if (input.status === "cancelled") return "cancelled";
  const departs = ms(input.runwayDepartureAt) ?? ms(input.departureAt);
  if (departs === null) return null;
  const lands = ms(input.runwayArrivalAt) ?? ms(input.actualArrivalAt) ?? ms(input.arrivalAt);
  if (nowMs < departs) {
    const ahead = departs - nowMs;
    if (ahead <= BOARDING_WINDOW_MS) return "boarding";
    return ahead <= TO_AIRPORT_WINDOW_MS ? "toAirport" : "scheduled";
  }
  if (lands === null) return null;
  return nowMs < lands ? "airborne" : "landed";
}
