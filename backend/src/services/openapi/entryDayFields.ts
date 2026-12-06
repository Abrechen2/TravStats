import { z } from "zod";
import { timeValueSchema } from "../../shared/time/wire";
import { FLIGHT_PHASES } from "../../shared/flightPhase";

/**
 * The additive "where is the person in this entry" fields of the Companion contract
 * (spec 2026-12-06-app-follows-server, S1). Display only, like `trip.travelDay`: nothing a count
 * or a status reads. The optional request header `X-Client-Zone` sets the zone for this response.
 */
export const entryTravelDayField = z
  .object({
    n: z.number().int().min(1).describe("The day of the entry today, 1..m"),
    m: z.number().int().min(1).describe("Days of the stored span"),
    today: z.string().describe("The date on the wall where the person is, `YYYY-MM-DD`"),
    zone: z.string().describe("The zone that date was read in"),
  })
  .nullable()
  .describe(
    "Null unless the entry is under way on the traveller's calendar (same as trip.travelDay)."
  );

export const stayNightField = z
  .object({
    n: z.number().int().min(1).describe("Tonight is night n of the stay"),
    m: z.number().int().min(1).describe("Nights of the stay (check-out day minus check-in day)"),
  })
  .nullable()
  .describe(
    "Null outside the stay's nights, on the check-out day itself, and for a dateless stay."
  );

export const daysUntilField = z
  .number()
  .int()
  .min(0)
  .nullable()
  .describe(
    "Whole calendar days from `today` (the traveller's day, ADR 0004) to the entry's first local " +
      "day: 0 = starts today (the start day is also day 1 of `travelDay`). Null for an undated entry and one that began before today."
  );

export const todayField = z
  .object({
    date: z.string().describe("The date on the wall where the person is, `YYYY-MM-DD`"),
    zone: z.string().describe("The zone that date was read in"),
  })
  .describe("The traveller's current calendar day (ADR 0004); display only.");

export const nightsField = z
  .number()
  .int()
  .min(0)
  .nullable()
  .describe(
    "Nights of the stored span: last local day minus first local day (a same-day span is 0). " +
      'Null for an undated or open-ended span — never a 0 for "unknown".'
  );

export const spanDaysField = z
  .number()
  .int()
  .min(1)
  .nullable()
  .describe(
    "Days of the stored span, both ends counted (a one-day span is 1). Null for an undated or " +
      "open-ended span."
  );

// Optional: only the read endpoints (list, detail) carry them; a create/update answer does not.
export const cruiseDayFieldShape = {
  travelDay: entryTravelDayField.optional(),
  daysUntil: daysUntilField.optional(),
  nights: nightsField.optional(),
};

export const roadtripDayFieldShape = {
  travelDay: entryTravelDayField.optional(),
  daysUntil: daysUntilField.optional(),
  days: spanDaysField.optional(),
};

export const stayDayFieldShape = {
  travelDay: entryTravelDayField.optional(),
  night: stayNightField.optional(),
  daysUntil: daysUntilField.optional(),
};

export const flightPhaseField = z
  .enum(FLIGHT_PHASES)
  .nullable()
  .describe(
    "Where the flight is now, from its stored instants and the server clock: `scheduled` (more " +
      "than 3 h before departure), `toAirport` (3 h to 45 min before: on the way to the airport), " +
      "`boarding` (inside the last 45 min), `airborne` (departed, " +
      "not landed), `landed`, `cancelled`. Null when it cannot be derived (a date-only flight, " +
      "or departed with no arrival instant) — never a guess."
  );

export const reachedField = z
  .boolean()
  .nullable()
  .describe(
    "Whether the entry has begun, decided by the server (ADR 0004 rule 5): an instant against " +
      "now, a day through the instant it begins in the entry's own zone — never the traveller's " +
      "zone or a client header. Null for an entry without a start or with only a month/year."
  );

/** A timeline entry the route includes loosely, plus the one field this contract adds. */
export const reachedRow = (what: string) =>
  z
    .object({ reached: reachedField.optional() })
    .catchall(z.unknown())
    .describe(`The ${what} row, as the route includes it; GET /trips/{id} adds \`reached\``);

export const flightProgressField = z
  .number()
  .min(0)
  .max(1)
  .nullable()
  .describe(
    "Only in phase `toAirport`: how far along the way to the departure airport the account's " +
      "latest TravTrack fix is, 0..1 — 1 minus the straight-line distance now over the " +
      "distance at the earliest fix inside the 3 h window (1 within 500 m of the airport). " +
      "Null in every other phase and without a fix of at most 15 minutes old."
  );

export const etaAtAirportField = timeValueSchema
  .nullable()
  .describe(
    "Only in phase `toAirport`: a TimeValue at the departure airport's clock. Straight-line " +
      "distance to the airport over the speed of the latest fix (its reported speed, else the " +
      "speed between it and a fix at least 2 minutes older), so a road or rail route reads " +
      "optimistic. Null when the account is not moving (under 1 m/s), has no such speed, has no " +
      "fix of at most 15 minutes old, or the flight has no airport position."
  );

const dayRowSchema = z.object({
  fromUtc: z
    .string()
    .describe("The instant this calendar day begins in the traveller's zone, ISO 8601 UTC"),
  daysUntil: daysUntilField,
  travelDay: z
    .object({
      n: z.number().int().min(1).describe("Day n of the entry's stored span on that day"),
      m: z.number().int().min(1).describe("Days of the stored span"),
    })
    .nullable()
    .describe("Null on a day outside the entry's span, and for an entry with no dated span."),
});

export const days7Field = z
  .array(dayRowSchema)
  .length(7)
  .describe(
    "The widget's week: today and the next six days in the traveller's zone (`today.zone`), " +
      "each with the countdown and the day n/m AS READ ON THAT DAY. A widget shows the row with " +
      "the latest `fromUtc` at or before now and computes nothing."
  );
