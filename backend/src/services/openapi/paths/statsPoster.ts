import { registry } from "../registry";
import { posterQuerySchema } from "../../../routes/stats/poster";
import { posterResponseSchema } from "../../../schemas/statsPoster";
import { yearScopeErrors } from "./statsYearScope";

const poster = registry.register("StatsPoster", posterResponseSchema.openapi("StatsPoster"));

registry.registerPath({
  method: "get",
  path: "/stats/poster",
  summary: "The sea, stay and place poster figures of one year",
  description:
    "Every figure on the year's sea, stay and place posters, counted on the server with its own " +
    "counting rules. `year` is required. A body (`sea`, `stay`, `place`) is null when nothing of " +
    "its kind happened that year; a figure that cannot be derived is null, never 0. A cruise " +
    "belongs to the year it departed in, a stay to the year it began in, a place visit to the " +
    "year of its own local day; only cruises sailed, stays over and visits that have happened count.",
  tags: ["Stats"],
  request: { query: posterQuerySchema },
  responses: {
    200: { description: "Poster figures", content: { "application/json": { schema: poster } } },
    ...yearScopeErrors,
  },
});
