import { z } from "zod";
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

// Optional: only the read endpoints (list, detail) carry them; a create/update answer does not.
export const cruiseDayFieldShape = {
  travelDay: entryTravelDayField.optional(),
  daysUntil: daysUntilField.optional(),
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
      "than 45 min before departure), `boarding` (inside those 45 min), `airborne` (departed, " +
      "not landed), `landed`, `cancelled`. Null when it cannot be derived (a date-only flight, " +
      "or departed with no arrival instant) — never a guess."
  );
