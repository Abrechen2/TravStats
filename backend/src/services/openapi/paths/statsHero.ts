import { z } from "zod";
import { registry } from "../registry";
import { heroCountFields } from "../heroFields";
import { statsScopeSchema, yearQuery, yearScopeErrors } from "./statsYearScope";

const heroStatsResponse = registry.register(
  "HeroStats",
  z
    .object({
      distanceKm: z.number().describe("Total distance flown, in km"),
      flights: z.number(),
      countries: z.number(),
      airports: z
        .number()
        .describe("Distinct airports the countable flights touched, account-wide (trips or not)"),
      ports: z
        .number()
        .describe(
          "Distinct ports of sailed cruises (stops, departure, arrival; sea days are not ports) " +
            "and completed ferry terminals, account-wide, by trimmed name"
        ),
      busStops: z
        .number()
        .describe("Distinct stations of completed bus rides, account-wide, by trimmed name"),
      co2Kg: z.number(),
      flightTimeMinutes: z.number().describe("Total flight time, in minutes"),
      ...heroCountFields,
      scope: statsScopeSchema,
    })
    .openapi("HeroStats")
);

registry.registerPath({
  method: "get",
  path: "/stats/hero",
  summary: "Composed hero aggregate",
  description:
    "Single aggregate combining totals from /stats/summary, /stats/airports " +
    "and /stats/fun, for dashboard hero widgets. With `year`, every figure — " +
    "countries included — covers that local calendar year. `airports`, `ports` and `busStops` count distinct places " +
    "over the whole account, entries outside trips included; cancelled and planned entries do not count.",
  tags: ["Stats"],
  request: { query: yearQuery },
  responses: {
    200: {
      description: "Hero stats",
      content: { "application/json": { schema: heroStatsResponse } },
    },
    ...yearScopeErrors,
  },
});
