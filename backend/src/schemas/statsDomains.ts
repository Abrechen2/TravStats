import { z } from "./zod";

/**
 * Shapes for the cross-domain `/stats` answers.
 *
 * Same arrangement as `statsAircraft.ts` and `statsFlights.ts`: described once
 * here, inferred by the code (forgejo#52).
 */

// ─── /stats/records ──────────────────────────────────────────────────────────

export const recordIdSchema = z.enum([
  "longest-flight",
  "shortest-flight",
  "busiest-day",
  "longest-aloft",
  "biggest-delay",
  "northernmost",
  "longest-streak",
]);

export const recordUnitSchema = z.enum(["km", "minutes", "flights", "days", "degrees-north"]);

export const travelRecordSchema = z
  .object({
    id: recordIdSchema,
    value: z.number(),
    unit: recordUnitSchema,
    flightId: z.string().optional().openapi({
      description: "The flight this record is about, when it is about one.",
    }),
    airportIata: z.string().optional().openapi({
      description: "The airport it is about, when the record names a place rather than a leg.",
    }),
    depIata: z.string().nullable().optional(),
    arrIata: z.string().nullable().optional(),
    flightNumber: z.string().nullable().optional(),
    durationMinutes: z.number().nullable().optional(),
    date: z.string().optional().openapi({ description: '"YYYY-MM-DD" — a single day.' }),
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    legs: z.array(z.string()).optional().openapi({
      description: "Legs flown on the busiest day, in departure order.",
    }),
  })
  .openapi({
    description:
      "Raw parts a client may render; never pre-composed prose. A record the data " +
      "cannot support is absent rather than present with a zero.",
  });

export const furthestPointSchema = z
  .object({
    kind: z.enum(["airport", "port", "place", "lodging"]),
    lat: z.number(),
    lon: z.number(),
    name: z.string().nullable(),
    iata: z.string().optional().openapi({ description: "Only for an airport." }),
    refId: z.string().optional().openapi({
      description: "The caller's own place or lodging id; absent for an airport or a port.",
    }),
    source: z
      .object({ kind: z.enum(["flight", "cruise", "ferry"]), id: z.string() })
      .optional()
      .openapi({
        description:
          "The counted flight, cruise or ferry journey behind the selected airport or port.",
      }),
    stayId: z.string().optional().openapi({
      description: "Only for a lodging: its latest visited stay within the asked period.",
    }),
  })
  .openapi({
    description:
      "A located point that counts under its domain's own rule: an airport of a counted " +
      "flight, a matched port of a counted cruise or ferry, a visited place or a visited stay's house.",
  });

export const furthestPointsSchema = z
  .object({
    northernmost: furthestPointSchema.nullable(),
    southernmost: furthestPointSchema.nullable(),
  })
  .openapi({
    description:
      "The extreme points over every domain, beside the flight-only `northernmost` record. " +
      "Null when nothing located counts; never a zero. Ties resolve by kind, longitude, name.",
  });

export const travelRecordsResponseSchema = z
  .object({
    success: z.boolean(),
    data: z.object({
      records: z.array(travelRecordSchema),
      furthestPoints: furthestPointsSchema,
    }),
  })
  .openapi({
    description:
      "Enveloped, unlike most of this router. That is one of the twelve frozen " +
      "leaks the response-shape ratchet records (docs/adr/0001-api-response-shape.md) " +
      "— described here rather than quietly corrected, because a client already " +
      "reads it this way.",
  });

// ─── /stats/travel-account ───────────────────────────────────────────────────

export const travelAccountYearSchema = z.object({
  year: z.string(),
  days: z
    .number()
    .int()
    .openapi({
      description:
        "Nights the year contributes — its length, or for the current year the nights " +
        "that are over (up to last night), so a year in progress is not measured " +
        "against a length it has not reached. The buckets add up to this.",
    }),
  hotelNights: z.number().int(),
  seaNights: z.number().int(),
  railNights: z
    .number()
    .int()
    .openapi({
      description:
        "Nights on a completed night train — a sleeper, a couchette, a night category " +
        "(NJ, EN, NZ), or a ride timed overnight — from its departure day to its arrival " +
        "day on the stations' calendars.",
    }),
  busNights: z
    .number()
    .int()
    .openapi({
      description:
        "Nights on a completed night bus — a ride whose clocks say it ran overnight (at " +
        "least six hours, a later arrival day on the terminals' calendars); a date-only " +
        "ride claims none (forgejo#263). 0 while the bus domain is hidden.",
    }),
  airNights: z.number().int().openapi({
    description: "A flight whose departure and arrival fall on different dates.",
  }),
  unassignedNights: z
    .number()
    .int()
    .openapi({
      description:
        "Nights no record accounts for — the remainder. NOT nights at home: a missing " +
        "record proves nothing, and no record type says a night was spent at home " +
        "(forgejo#266). An incomplete logbook shows up here.",
    }),
});

export const travelAccountSchema = z.object({
  years: z.array(travelAccountYearSchema),
  undatedStays: z
    .number()
    .int()
    .openapi({
      description:
        "Stays with no usable date. They count in the totals — a hotel you cannot " +
        "date is still one you slept in — and in no year, because a guessed " +
        "position would be indistinguishable from a known one. Includes free-pitch " +
        "nights at an undated roadtrip station, which are the same fact.",
    }),
  undatedNightTrains: z
    .number()
    .int()
    .openapi({
      description:
        "Completed night trains with no known arrival day: a night on board that no " +
        "year can hold. Their nights are in no bucket.",
    }),
  contestedNights: z
    .number()
    .int()
    .openapi({
      description:
        "Nights claimed by more than one record, counted once and given to the first of " +
        "sea, hotel, night train, air — reported rather than silently picked.",
    }),
});

export const tripAccountRowSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  status: z.string(),
  category: z.string().nullable(),
  days: z.number().int().nullable().openapi({
    description: "Null when the trip carries no dates at all — then coverage is unanswerable.",
  }),
  coveredDays: z
    .number()
    .int()
    .nullable()
    .openapi({
      description:
        "Days inside the trip with a hotel night, a night at sea, a night on a night train, " +
        "or a night in the air.",
    }),
  uncoveredDays: z.number().int().nullable().openapi({
    description: "Days inside the trip with none of those. The nudge: something is missing here.",
  }),
  spendByCurrency: z.record(z.string(), z.number()).openapi({
    description:
      "Amounts by original currency, NEVER summed across them. The server's one trip-cost " +
      "rule (shared/tripCost.ts): a booking price once and all-in, else the entry's own " +
      "price (a flight's with taxes and fees); a recorded 0 is free, a missing price is " +
      "left out and counted in `unpricedEntries`.",
  }),
  spendBaseByCurrency: z.record(z.string(), z.number()).openapi({
    description:
      "The slice of the spend that carries an FX snapshot, by the base currency the " +
      "snapshot was taken in. Amounts without one are in `spendByCurrency` only.",
  }),
  unpricedEntries: z
    .number()
    .int()
    .openapi({
      description:
        "Live entries whose cost cannot be stated — no price recorded on them or their " +
        "booking, or an amount with no currency. Above 0, `spendByCurrency` is a lower bound.",
    }),
  journalEntries: z.number().int(),
  photoCount: z.number().int(),
});

const keyedCountSchema = z.object({ key: z.string(), count: z.number().int() });

export const tripAccountSchema = z.object({
  trips: z.array(tripAccountRowSchema),
  tripsWithDates: z.number().int(),
  fullyCoveredTrips: z.number().int().openapi({
    description: "Trips whose every travelling day is accounted for.",
  }),
  totalUncoveredDays: z.number().int(),
  avgTripDays: z.number().nullable(),
  longestTripDays: z.number().int().nullable(),
  byCategory: z.array(
    z.object({ key: z.string(), trips: z.number().int(), days: z.number().int() })
  ),
  byTag: z.array(z.object({ key: z.string(), trips: z.number().int() })),
  moods: z.array(keyedCountSchema),
  weather: z.array(keyedCountSchema),
  journalEntries: z.number().int(),
});

const amountsByCurrency = z.record(z.string(), z.number()).openapi({
  description: "Amount per ISO 4217 code, NEVER summed across currencies. Empty when none.",
});

export const expenseAccountSchema = z
  .object({
    count: z.number().int(),
    totalByCurrency: amountsByCurrency,
    years: z.array(
      z.object({
        year: z.string(),
        count: z.number().int(),
        byCurrency: amountsByCurrency,
      })
    ),
    undatedByCurrency: amountsByCurrency.openapi({
      description:
        "Expenses with no day: in the total, in no year — a guessed year would look " +
        "exactly like a known one.",
    }),
  })
  .openapi({
    description:
      "Ferry tickets, tolls, pitch fees, fuel (forgejo#140) — every expense of the " +
      "caller's trips and sections, by the local day it was paid. No FX snapshot, so " +
      "no base-currency figure.",
  });

export const travelAccountResponseSchema = z.object({
  account: travelAccountSchema,
  trips: tripAccountSchema,
  expenses: expenseAccountSchema,
});

export type TravelRecord = z.infer<typeof travelRecordSchema>;
export type RecordId = z.infer<typeof recordIdSchema>;
export type RecordUnit = z.infer<typeof recordUnitSchema>;
export type TravelAccountYear = z.infer<typeof travelAccountYearSchema>;
export type TravelAccount = z.infer<typeof travelAccountSchema>;
export type TripAccountRow = z.infer<typeof tripAccountRowSchema>;
export type TripAccount = z.infer<typeof tripAccountSchema>;
export type ExpenseAccount = z.infer<typeof expenseAccountSchema>;
