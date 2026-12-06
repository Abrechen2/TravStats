import { flightPhase, type FlightPhase } from "../shared/flightPhase";
import { now } from "../shared/time/clock";
import type { FlightTimes } from "../schemas/times";

/** `phase` of an enriched flight, from the instants `times` already carries and the injected clock. */
export function withFlightPhase<T extends { status: string; times: FlightTimes }>(
  flight: T
): T & { phase: FlightPhase | null } {
  const t = flight.times;
  const minute = (v: { utc: string; precision: string } | null | undefined) =>
    v && v.precision === "minute" ? v.utc : null;
  return {
    ...flight,
    phase: flightPhase(
      {
        status: flight.status,
        departureAt: minute(t.departure),
        arrivalAt: minute(t.arrival),
        runwayDepartureAt: minute(t.runwayDeparture),
        runwayArrivalAt: minute(t.runwayArrival),
        actualArrivalAt: minute(t.actualArrival),
      },
      now().getTime()
    ),
  };
}
