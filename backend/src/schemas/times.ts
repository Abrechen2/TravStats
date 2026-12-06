import { z } from "./zod";
import { localDateValueSchema, timeValueSchema } from "../shared/time/wire";

/**
 * The `times` object each entity carries on the read side (ADR 0002 D3,
 * phase 4): every time value of the row in the shape clients display —
 * `TimeValue` for an instant at a place, `LocalDateValue` for a calendar day.
 *
 * Additive: the legacy fields beside it (`departureTime`, `checkIn`, …) stay
 * until the Companion has moved (companion#24, phase 6). A client that reads
 * `times` never needs a zone library and never computes a zone.
 *
 * A member is null when the row has no such value (a flight without an
 * arrival time, a dateless stay) — never a placeholder.
 *
 * The builders are per domain (`services/<domain>/timesDto.ts`) and typed by
 * these schemas, so the spec and the payload cannot drift apart.
 */

const time = timeValueSchema.nullable();
const day = localDateValueSchema.nullable();

/**
 * The booking deadlines (forgejo#285) a stay, a rental and a booking share.
 * A cancellation deadline is EITHER an instant (`freeCancellationUntil`) OR a
 * day (`freeCancellationOn`) — at most one is non-null; nothing invents an hour.
 */
const deadlineMembers = {
  freeCancellationUntil: time.describe(
    "Free cancellation until this instant, on the clock it was stated on; null when not " +
      "recorded or known only to the day."
  ),
  freeCancellationOn: day.describe(
    "Free cancellation until the END of this local day — the deadline known only to the day. " +
      "`zone` is the place's, null for an entity without one. Null when not recorded or when " +
      "`freeCancellationUntil` holds the instant."
  ),
  paymentDue: day.describe(
    "The day payment is due — a calendar day with no zone; null when not recorded."
  ),
};

export const flightTimesSchema = z
  .object({
    departure: time,
    arrival: time,
    actualDeparture: time.describe(
      "Off-block as a provider reported it, at the departure airport."
    ),
    actualArrival: time,
    runwayDeparture: time.describe("Wheels-up as a provider reported it."),
    runwayArrival: time,
    onlineCheckInOpens: time.describe(
      "When online check-in opens, on the clock it was stated on (forgejo#285); null when " +
        "not recorded — never derived from the departure."
    ),
  })
  .openapi("FlightTimes", {
    description:
      "Scheduled and reported times at their airports. `zoneSource: catalogue` marks a " +
      "flight written before zones were stored, read in today's catalogue zone.",
  });
export type FlightTimes = z.infer<typeof flightTimesSchema>;

export const railTimesSchema = z
  .object({ departure: time, arrival: time, actualDeparture: time, actualArrival: time })
  .openapi("RailTimes", { description: "Planned and actual times at their stations." });
export type RailTimes = z.infer<typeof railTimesSchema>;

/** A bus ride's times — rail's shape under the bus name (the two ends carry rail's columns). */
export const busTimesSchema = z
  .object({ departure: time, arrival: time, actualDeparture: time, actualArrival: time })
  .openapi("BusTimes", { description: "Planned and actual times at their terminals." });
export type BusTimes = z.infer<typeof busTimesSchema>;

/** A ferry crossing's times — rail's shape under the ferry name (its ports carry rail's columns). */
export const ferryTimesSchema = z
  .object({ departure: time, arrival: time, actualDeparture: time, actualArrival: time })
  .openapi("FerryTimes", { description: "Planned and actual times at their ports." });
export type FerryTimes = z.infer<typeof ferryTimesSchema>;

export const rentalTimesSchema = z
  .object({
    pickup: time.describe(
      "Booked pickup at the pickup station's clock; precision day without an hour."
    ),
    return: time.describe("Booked return at the return station's clock."),
    actualPickup: time.describe("Pickup as an agreement, an invoice or the user recorded it."),
    actualReturn: time,
    depositPaid: day.describe(
      "The day the deposit was held, as the statement shows it — no zone (forgejo#238)."
    ),
    depositReturned: day.describe("The day the deposit came back; null while it is held."),
    ...deadlineMembers,
  })
  .openapi("RentalTimes", { description: "Booked and actual times at their stations." });
export type RentalTimes = z.infer<typeof rentalTimesSchema>;

export const stayTimesSchema = z
  .object({
    checkIn: day.describe("The check-in day at the hotel; precision month/year for a vague stay."),
    checkOut: day,
    checkInAt: time.describe(
      "Check-in day plus its time on the hotel's clock; null without a time."
    ),
    checkOutAt: time,
    ...deadlineMembers,
  })
  .openapi("StayTimes", { description: "A stay's days and, where known, its hours." });
export type StayTimes = z.infer<typeof stayTimesSchema>;

export const bookingTimesSchema = z.object(deadlineMembers).openapi("BookingTimes", {
  description: "A booking's deadlines (forgejo#285): free cancellation and payment due.",
});
export type BookingTimes = z.infer<typeof bookingTimesSchema>;

export const visitTimesSchema = z
  .object({
    visitedAt: time.describe(
      "When the place was visited. Precision `unknown`: the day is kept, the time of day " +
        "could not be established (Q4)."
    ),
  })
  .openapi("VisitTimes");
export type VisitTimes = z.infer<typeof visitTimesSchema>;

export const placeTimesSchema = z
  .object({
    lastVisit: time.describe("The most recent completed visit, as that visit's own TimeValue."),
  })
  .openapi("PlaceTimes");
export type PlaceTimes = z.infer<typeof placeTimesSchema>;

export const cruiseTimesSchema = z
  .object({ start: day, end: day })
  .openapi("CruiseTimes", { description: "Embarkation and disembarkation days at their ports." });
export type CruiseTimes = z.infer<typeof cruiseTimesSchema>;

export const cruiseStopTimesSchema = z
  .object({
    date: day,
    arrival: time,
    departure: time,
    allAboard: time.describe(
      "The all-aboard time (typed HH:mm) as an instant on the port's clock; null without a time, " +
        "a day or the port's zone."
    ),
  })
  .openapi("CruiseStopTimes", {
    description: "A port call's day and hours on the port's clock; a sea day has a day only.",
  });
export type CruiseStopTimes = z.infer<typeof cruiseStopTimesSchema>;

export const tripTimesSchema = z.object({ start: day, end: day }).openapi("TripTimes", {
  description:
    "The trip's first and last day — the local days of its first departure and last " +
    "arrival; a span the user typed names no place, so its days carry no zone.",
});
export type TripTimes = z.infer<typeof tripTimesSchema>;

export const tripStopTimesSchema = z.object({ start: time, end: time }).openapi("TripStopTimes", {
  description: "A timeline stop's start and end on the stop's clock.",
});
export type TripStopTimes = z.infer<typeof tripStopTimesSchema>;

export const journalEntryTimesSchema = z
  .object({ day })
  .openapi("JournalEntryTimes", { description: "The day a journal entry is written about." });
export type JournalEntryTimes = z.infer<typeof journalEntryTimesSchema>;

export const noteTimesSchema = z
  .object({
    occurredAt: timeValueSchema.describe(
      "When the note is filed, on the clock of the zone it was written in; precision `day` " +
        "for a note dated to the day only."
    ),
    day: localDateValueSchema.describe(
      "The day the note belongs to — read in the zone it was written in, not the reader's."
    ),
  })
  .openapi("NoteTimes", { description: "A standalone note's moment and its day." });
export type NoteTimes = z.infer<typeof noteTimesSchema>;

export const roadtripStationTimesSchema = z
  .object({ start: day, end: day })
  .openapi("RoadtripStationTimes", {
    description: "The days of a station's nights, on the station's clock.",
  });
export type RoadtripStationTimes = z.infer<typeof roadtripStationTimesSchema>;

export const photoTimesSchema = z
  .object({
    takenAt: time.describe(
      "When the photo was taken, on the clock of where it was taken (its own coordinates). " +
        "`zone` is null when the server holds no position — then `local` is the UTC reading."
    ),
  })
  .openapi("PhotoTimes");
export type PhotoTimes = z.infer<typeof photoTimesSchema>;

export const workoutTimesSchema = z
  .object({
    startedAt: time.describe(
      "When the recording began, on the clock of its first vertex; precision `day` for a " +
        "recording without timestamps (`timesKnown: false`)."
    ),
  })
  .openapi("WorkoutTimes");
export type WorkoutTimes = z.infer<typeof workoutTimesSchema>;

/** Every `times` component by its OpenAPI name — registered in one loop. */
export const TIMES_SCHEMAS = {
  FlightTimes: flightTimesSchema,
  RailTimes: railTimesSchema,
  BusTimes: busTimesSchema,
  FerryTimes: ferryTimesSchema,
  RentalTimes: rentalTimesSchema,
  StayTimes: stayTimesSchema,
  BookingTimes: bookingTimesSchema,
  VisitTimes: visitTimesSchema,
  PlaceTimes: placeTimesSchema,
  CruiseTimes: cruiseTimesSchema,
  CruiseStopTimes: cruiseStopTimesSchema,
  TripTimes: tripTimesSchema,
  TripStopTimes: tripStopTimesSchema,
  JournalEntryTimes: journalEntryTimesSchema,
  RoadtripStationTimes: roadtripStationTimesSchema,
  NoteTimes: noteTimesSchema,
  PhotoTimes: photoTimesSchema,
  WorkoutTimes: workoutTimesSchema,
} as const;
