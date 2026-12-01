import { z } from "zod";

import { registry } from "../registry";
import { errorContent } from "./shared";

/**
 * Time at places (spec 2026-11-29-time-at-places). Every figure is
 * `{value | null, reason, coverage, days}`: `value` null with a `reason`
 * (`noData | thinCoverage | noPlace | privacyZone`) when the days were not
 * measured well enough — never 0.
 */

const tags = ["TravTrack"];
const disabled = { description: "TRAVTRACK_DISABLED or a read-only token", content: errorContent };

const coverage = z.object({ measuredDays: z.number().int(), totalDays: z.number().int() });
const reason = z.enum(["noData", "thinCoverage", "noPlace", "privacyZone"]).nullable();
const figure = <T extends z.ZodTypeAny>(value: T) =>
  z.object({
    value: value.nullable(),
    reason,
    coverage,
    days: z.array(z.string()).describe("The local days the figure rests on, oldest first"),
  });

const ms = z.number().describe("Milliseconds of measured time");

const office = z.object({
  totalMs: ms,
  days: z.number().int().describe("Days with at least 30 minutes at the office"),
  sessions: z.number().int(),
  typicalBlockMs: ms.nullable().describe("Median of each office day's longest uninterrupted piece"),
  longestBlockMs: ms.nullable(),
  months: z.array(
    z.object({
      month: z.string(),
      days: z.number().int(),
      ms,
      sessions: z.number().int(),
      coverage,
    })
  ),
});
const home = z.object({
  totalMs: ms,
  perMeasuredDayMs: ms.nullable(),
  months: z.array(z.object({ month: z.string(), ms })),
});
const stayFigure = figure(z.object({ nights: z.number().int().nullable(), presenceMs: ms })).extend(
  {
    stayId: z.string(),
    name: z.string(),
    fromDay: z.string(),
    untilDay: z.string(),
  }
);
const hotels = figure(
  z.object({
    stays: z.number().int(),
    nights: z.number().int(),
    nightsKnown: z.boolean(),
    presenceMs: ms,
  })
).extend({ stays: z.array(stayFigure) });
const customers = z.object({
  totalMs: ms,
  customers: z.array(
    z.object({ name: z.string(), ms, days: z.number().int(), sessions: z.number().int() })
  ),
});
const budget = z.object({
  totalMs: ms,
  business: ms,
  private: ms,
  mixed: ms,
  unknown: ms,
  purposes: z.array(z.object({ key: z.string(), label: z.string().nullable(), ms })),
});
const tripPrivate = figure(z.object({ privateMs: ms, totalMs: ms })).extend({
  trips: z.array(
    figure(z.object({ privateMs: ms, totalMs: ms })).extend({
      tripId: z.string(),
      name: z.string(),
    })
  ),
});
const habit = z.object({
  listId: z.string(),
  name: z.string(),
  visits: z.number().int(),
  hoursMs: ms.nullable(),
  hoursReason: reason,
  favourites: z.array(
    z.object({ placeId: z.string(), name: z.string(), visits: z.number().int(), ms: ms.nullable() })
  ),
  revisitDays: z.number().nullable().describe("Median days between dated visits"),
  coverage,
  days: z.array(z.string()),
});
const commute = z.object({
  commuteMs: ms,
  officeMs: ms,
  legs: z.number().int(),
  minutesPerOfficeHour: z.number().nullable(),
});
const recovery = z.object({
  gaps: z.array(
    figure(z.object({ homeMs: ms })).extend({
      afterTripId: z.string(),
      afterName: z.string(),
      beforeTripId: z.string(),
      beforeName: z.string(),
      fromDay: z.string(),
      untilDay: z.string(),
      gapDays: z.number().int(),
    })
  ),
  medianGapDays: z.number().nullable(),
});

const daily = z.object({
  day: z.string(),
  homeMs: ms.nullable(),
  officeMs: ms.nullable(),
  measuredMs: ms.nullable().describe("Measured time of the day; null when it was not measured"),
  reason,
});

registry.registerPath({
  method: "get",
  path: "/time-at-places/stats",
  summary: "Time at places — the statistics of a year",
  description:
    "Read from the stored day totals (rebuilt nightly and on `POST /time-at-places/rebuild`); " +
    "`freshness` says how current they are. The period starts at the first measured day.",
  tags,
  request: {
    query: z.object({ year: z.string().optional().describe('A year or "all" (default)') }),
  },
  responses: {
    200: {
      description: "The figures",
      content: {
        "application/json": {
          schema: z.object({
            year: z.union([z.number().int(), z.literal("all")]),
            from: z.string().nullable(),
            until: z.string().nullable(),
            ruleVersion: z.number().int(),
            freshness: z.object({
              builtAt: z.string().nullable(),
              pendingDays: z.number().int(),
              totalDays: z.number().int(),
              ruleVersion: z.number().int().nullable(),
              currentRuleVersion: z.number().int(),
              truncated: z.boolean(),
            }),
            coverage,
            office: figure(office),
            home: figure(home),
            hotels,
            customers: figure(customers),
            budget: figure(budget),
            tripPrivate,
            habits: z.array(habit),
            commute: figure(commute),
            recovery,
            daily: z
              .array(daily)
              .describe("One entry per day of the period; null values carry a reason"),
          }),
        },
      },
    },
    400: { description: "VALIDATION_FAILED (year)", content: errorContent },
    403: disabled,
  },
});

registry.registerPath({
  method: "get",
  path: "/time-at-places/years",
  summary: "Time at places — the years with measured days",
  tags,
  responses: {
    200: {
      description: "Newest first",
      content: {
        "application/json": {
          schema: z.object({
            years: z.array(z.object({ year: z.number().int(), count: z.number().int() })),
          }),
        },
      },
    },
    403: disabled,
  },
});

registry.registerPath({
  method: "post",
  path: "/time-at-places/rebuild",
  summary: "Time at places — repair: rebuild the pending days now",
  description:
    "A repair tool, not the normal path: the figures are built after deploy and after each upload without it. Queues the rebuild for this account in the heavy-job slot.",
  tags,
  responses: {
    202: {
      description: "Queued",
      content: {
        "application/json": {
          schema: z.object({ queued: z.literal(true), pendingDays: z.number().int() }),
        },
      },
    },
    403: disabled,
  },
});
