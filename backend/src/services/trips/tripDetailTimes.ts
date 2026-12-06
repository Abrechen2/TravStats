import {
  withCruiseTimes,
  type CruiseStopTimeColumns,
  type CruiseTimeColumns,
} from "../cruise/timesDto";
import { withStayTimes, type StayTimeColumns } from "../lodging/timesDto";
import { withRailTimes, type RailTimeColumns } from "../rail/timesDto";
import { withBusTimes } from "../bus/timesDto";
import { rentalTimes, type RentalTimeColumns } from "../rental/timesDto";
import { withBusCo2, withFerryCo2, withRailCo2 } from "../co2/rideDto";
import {
  rentalCo2,
  type BusCo2Row,
  type FerryCo2Row,
  type RailCo2Row,
  type RentalCo2Row,
} from "../co2/transportCo2";
import { isOneWay } from "../rental/rentalWrite";
import type { CruiseStopTimes, FlightTimes } from "../../schemas/times";
import { withBookingTimes } from "../deadlines/bookingTimesDto";
import { deadlineDayFields, type DeadlineColumns } from "../deadlines/bookingDeadlines";
import { now as clockNow } from "../../shared/time/clock";
import { reachedAt, withReached } from "./reached";
import {
  withJournalEntryTimes,
  withTripStopTimes,
  withTripTimes,
  type JournalTimeColumns,
  type TripStopTimeColumns,
  type TripTimeColumns,
} from "./timesDto";

/**
 * GET /trips/:id with `times` on the trip and on everything it lists
 * (ADR 0002 phase 4) — stops, journal entries, cruises and their port calls,
 * stays, rail and bus rides, and the bookings' deadlines (forgejo#285). Flights are enriched by the route (`enrichFlightsForClients`),
 * because that needs the airport catalogue. Kept out of `routes/trips.ts`,
 * which is at the 800-line limit.
 */
export function withTripDetailTimes<
  T extends TripTimeColumns & {
    stops: TripStopTimeColumns[];
    journalEntries: JournalTimeColumns[];
    cruises: Array<CruiseTimeColumns & { stops?: CruiseStopTimeColumns[] }>;
    lodgingStays: StayTimeColumns[];
    railJourneys: Array<RailTimeColumns & RailCo2Row>;
    ferryJourneys: Array<RailTimeColumns & FerryCo2Row>;
    busJourneys: Array<RailTimeColumns & BusCo2Row>;
    bookings: DeadlineColumns[];
    /** The route's flights, already enriched with `times`. */
    flights?: Array<{ times?: FlightTimes }>;
    rentalBookings: Array<
      RentalTimeColumns &
        RentalCo2Row &
        Parameters<typeof isOneWay>[0] & {
          pickupAirport?: { iata: string | null } | null;
          returnAirport?: { iata: string | null } | null;
        }
    >;
  },
>(trip: T): T {
  // `reached` on every timeline entry (S1c): one clock read for the whole response.
  const nowMs = clockNow().getTime();
  return {
    ...withTripTimes(trip),
    ...(trip.flights && {
      flights: trip.flights.map((f) => withReached(f, (t) => t.departure, nowMs)),
    }),
    stops: trip.stops.map((s) => withReached(withTripStopTimes(s), (t) => t.start, nowMs)),
    journalEntries: trip.journalEntries.map((e) =>
      withReached(withJournalEntryTimes(e), (t) => t.day, nowMs)
    ),
    cruises: trip.cruises.map((c) => {
      const cruise = withCruiseTimes(c);
      // `withCruiseTimes` has already given each port call its `times`.
      const calls = cruise.stops as Array<{ times?: CruiseStopTimes }> | undefined;
      return {
        ...withReached(cruise, (t) => t.start, nowMs),
        ...(calls && {
          stops: calls.map((s) => withReached(s, (t) => t.arrival ?? t.date, nowMs)),
        }),
      };
    }),
    lodgingStays: trip.lodgingStays.map((s) =>
      withReached(withStayTimes(s), (t) => t.checkInAt ?? t.checkIn, nowMs)
    ),
    railJourneys: trip.railJourneys.map((r) =>
      withReached(withRailCo2(withRailTimes(r)), (t) => t.departure, nowMs)
    ),
    // A bus ride's ends carry rail's columns, so rail's reader serves (forgejo#180).
    busJourneys: trip.busJourneys.map((r) =>
      withReached(withBusCo2(withBusTimes(r)), (t) => t.departure, nowMs)
    ),
    ferryJourneys: trip.ferryJourneys.map((r) =>
      withReached(withFerryCo2(withRailTimes(r)), (t) => t.departure, nowMs)
    ),
    bookings: trip.bookings.map(withBookingTimes),
    // Rentals carry their `times` too, deadlines included (forgejo#285).
    rentalBookings: trip.rentalBookings.map(({ pickupAirport, returnAirport, ...r }) => ({
      ...r,
      // The branches' airport codes, as the rental DTO sends them — not the airport rows.
      pickupIata: pickupAirport?.iata ?? null,
      returnIata: returnAirport?.iata ?? null,
      ...deadlineDayFields(r),
      // Derived, never stored — the trip map draws a one-way rental's link.
      oneWay: isOneWay(r),
      times: rentalTimes(r),
      co2: rentalCo2(r),
      reached: reachedAt(rentalTimes(r).pickup, nowMs),
    })),
  };
}
