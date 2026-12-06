import { z } from "zod";

import { registry } from "../registry";
import { errorContent } from "./shared";

registry.registerPath({
  method: "get",
  path: "/trips/stats",
  summary: "Trip figures: count, days, average, longest",
  description:
    "What the Companion used to add up from the list. Cancelled trips are not counted; a trip " +
    "without a start or an end day is named in `undated`, not counted as 0 days. `year` scopes " +
    "by the year a trip starts in. `totalDays`, `averageDays` and `longest` are null with " +
    "nothing to measure.",
  tags: ["Trips"],
  request: { query: z.object({ year: z.coerce.number().int().min(1900).max(2100).optional() }) },
  responses: {
    200: {
      description: "Trip figures",
      content: {
        "application/json": {
          schema: z.object({
            count: z.number().int(),
            undated: z.number().int(),
            totalDays: z.number().int().nullable(),
            averageDays: z.number().nullable().describe("One decimal"),
            longest: z
              .object({ id: z.string().uuid(), name: z.string(), days: z.number().int() })
              .nullable(),
          }),
        },
      },
    },
    400: { description: "Invalid query", content: errorContent },
  },
});
