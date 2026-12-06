import {
  dayOf,
  daysUntilDay,
  todayFor,
  widgetDays,
  type DayRow,
  type TodayValue,
} from "../entryDay/entryDay";
import { enrichFlightsForClients, type ClientFlight } from "../flightAirportFacts";
import type { FlightTimes } from "../../schemas/times";
import { loadTripDistances } from "../trip/tripDistance";

/**
 * The Companion's server-owned figures on `GET /trips` rows (S1): the km of every trip of the page in
 * one batch (constant query count, no N+1) and the countdown on the traveller's calendar (ADR 0004).
 */
export async function tripListExtras(
  userId: string,
  trips: ReadonlyArray<{
    id: string;
    startDay: Date | null;
    startDate: Date | null;
    endDay: Date | null;
    endDate: Date | null;
    flights: ReadonlyArray<ClientFlight & { id: string }>;
  }>,
  clientZone: string | null
): Promise<{
  today: TodayValue;
  fields: (t: {
    id: string;
    startDay: Date | null;
    startDate: Date | null;
    endDay: Date | null;
    endDate: Date | null;
    flights: ReadonlyArray<ClientFlight & { id: string }>;
  }) => {
    /** The page's nested flights, each now carrying `times`. */
    flights: Array<ClientFlight & { id: string; times: FlightTimes }>;
    totalDistanceKm: number | null;
    daysUntil: number | null;
    /** The widget's week for a trip under way today; null for every other trip. */
    days7: DayRow[] | null;
  };
}> {
  // One batched catalogue lookup for every nested flight of the page.
  const allFlights = trips.flatMap((t) => [...t.flights]);
  const enriched = await enrichFlightsForClients(allFlights);
  const timesById = new Map(allFlights.map((f, i) => [f.id, enriched[i].times]));
  const [distances, today] = await Promise.all([
    loadTripDistances(
      userId,
      trips.map((t) => t.id)
    ),
    todayFor(userId, clientZone),
  ]);
  return {
    today,
    fields: (t) => {
      const start = dayOf(t.startDay) ?? dayOf(t.startDate);
      const end = dayOf(t.endDay) ?? dayOf(t.endDate);
      const underWay = start !== null && end !== null && start <= today.date && today.date <= end;
      return {
        flights: t.flights.map((f) => ({ ...f, times: timesById.get(f.id) as FlightTimes })),
        totalDistanceKm: distances.get(t.id)?.totalDistanceKm ?? null,
        daysUntil: daysUntilDay(start, today.date),
        days7: underWay ? widgetDays(today, start, end) : null,
      };
    },
  };
}
