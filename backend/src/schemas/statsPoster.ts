import { z } from "./zod";

/**
 * The shape of `GET /stats/poster?year=` — the figures on a sea, a stay and a place poster for
 * ONE calendar year, so the Companion counts none of them from rows. A body is null when nothing
 * of its kind happened that year: no sea body, no invented ports (abstention, never 0).
 */

export const posterSeaSchema = z.object({
  cruises: z
    .number()
    .int()
    .openapi({
      description:
        "Sailed cruises that DEPARTED in the year; `ports`, `countries`, `atSea`, `km`, `ship` and `topPort` count these cruises only.",
    }),
  daysAboard: z
    .number()
    .int()
    .nullable()
    .openapi({
      description:
        "The SAME figure as `daysAboard` on `/stats/cruise?year=`: days of the year aboard every " +
        "sailed cruise touching it, each clipped to the year (`shared/cruiseDays.ts`), so it can " +
        "exceed what the departed cruises alone give. Null when none has a known span.",
    }),
  ports: z
    .number()
    .int()
    .openapi({ description: "Distinct ports called at (UN/LOCODE, else id)." }),
  countries: z.number().int().openapi({ description: "Distinct countries those ports lie in." }),
  atSea: z.number().int().openapi({ description: "Stops that are sea days." }),
  km: z.number().int().nullable().openapi({
    description: "Sailed km off the legs; null when no leg of these cruises carries a distance.",
  }),
  ship: z.string().nullable().openapi({
    description: "The ship with the most days aboard in the year; null when no cruise names one.",
  }),
  topPort: z.string().nullable().openapi({
    description: "The port called at most often, by city else name (ties alphabetical).",
  }),
});

export const posterStaySchema = z.object({
  stays: z.number().int().openapi({
    description: "Stays that began in the year and count (`lodgingCounting`: over, not cancelled).",
  }),
  nights: z.number().int(),
  cities: z.number().int().openapi({ description: "Distinct cities slept in." }),
  noChainNights: z.number().int().openapi({ description: "Nights in houses of no chain." }),
  longest: z.number().int().openapi({ description: "The longest single stay, in nights." }),
  topCity: z.string().nullable().openapi({ description: "The city with the most nights." }),
});

export const posterPlaceSchema = z.object({
  places: z
    .number()
    .int()
    .openapi({ description: "Distinct places with a dated visit in the year." }),
  visits: z.number().int(),
  cities: z.number().int(),
  countries: z.number().int(),
  topCity: z.string().nullable().openapi({ description: "The city with the most visits." }),
  topPlace: z.string().nullable().openapi({ description: "The place visited most often." }),
});

export const posterResponseSchema = z.object({
  year: z.number().int(),
  sea: posterSeaSchema.nullable(),
  stay: posterStaySchema.nullable(),
  place: posterPlaceSchema.nullable(),
});

export type PosterResponse = z.infer<typeof posterResponseSchema>;
