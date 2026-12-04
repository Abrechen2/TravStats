import { ROADTRIP_VEHICLES } from "../shared/tour/roadtrip";
import { z } from "./zod";

/** "Tour aus Track" (spec 2026-12-03-tour-from-track): the longest span one tour or roadtrip takes. */
export const TOUR_FROM_TRACK_MAX_MS = 14 * 86_400_000;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** `GET /travtrack/tour-from-track/suggest`: a day (and the tapped moment), or a start "bis nach Hause". */
export const tourSuggestQuerySchema = z.union([
  z
    .object({
      day: day.describe("The profile day to read, YYYY-MM-DD"),
      aroundMs: z.coerce
        .number()
        .int()
        .optional()
        .describe("The stop or leg the user started from: the outing holding it wins"),
    })
    .strict(),
  z
    .object({
      fromMs: z.coerce.number().int().describe("The start the user set"),
      toHome: z.literal("1").describe("Read the end as the first return home after the start"),
    })
    .strict(),
]);

/** `POST /travtrack/tour-from-track`. */
export const tourFromTrackBodySchema = z
  .object({
    fromMs: z.number().int().nonnegative().describe("Start of the ride, epoch milliseconds"),
    untilMs: z.number().int().nonnegative().describe("End of the ride, epoch milliseconds"),
    name: z.string().trim().min(1).max(200),
    vehicle: z.enum(ROADTRIP_VEHICLES).describe("What the ride was in; any vehicle a route knows"),
    vehicleName: z.string().trim().max(120).nullish(),
    stationNames: z
      .record(z.string().max(80), z.string().trim().max(200))
      .optional()
      .describe("Station titles by preview key; a station without one keeps its preview name"),
  })
  .strict()
  .refine((b) => b.untilMs > b.fromMs, "The span must end after it starts")
  .refine((b) => b.untilMs - b.fromMs <= TOUR_FROM_TRACK_MAX_MS, "At most 14 days at once");

export type TourFromTrackBody = z.infer<typeof tourFromTrackBodySchema>;
