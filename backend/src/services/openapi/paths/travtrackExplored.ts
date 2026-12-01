import { z } from "zod";

import { registry } from "../registry";
import { errorContent } from "./shared";
import { travTrackExploredQuerySchema } from "../../../schemas/travtrack";

/** TravTrack's explored map (TravTrack plan L1). */

const explored = z.object({
  cellZoom: z
    .union([z.literal(14), z.literal(17)])
    .describe("Web-Mercator zoom of cell coordinates"),
  cellSize: z
    .number()
    .int()
    .optional()
    .describe(
      "Side length in cellZoom tiles; defaults to 1. Larger answers use aligned parent tiles."
    ),
  cells: z
    .array(z.tuple([z.number().int(), z.number().int()]).describe("`[x, y]` tile at cellZoom"))
    .describe(
      "Explored Web-Mercator cells with origins on the returned cellZoom grid; " +
        "privacy rules are applied before aggregation. " +
        "No time, no point."
    ),
});

registry.registerPath({
  method: "get",
  path: "/travtrack/explored",
  summary: "The explored map",
  description:
    "The account's explored tiles in a box, aggregated as needed. At most 50 000 tiles per " +
    "answer. Only while TravTrack is on.",
  tags: ["TravTrack"],
  request: { query: travTrackExploredQuerySchema },
  responses: {
    200: { description: "The tiles", content: { "application/json": { schema: explored } } },
    400: {
      description: "VALIDATION_FAILED: not a box",
      content: errorContent,
    },
    409: {
      description:
        "TRAVTRACK_EXPLORED_UNAVAILABLE: the account's privacy zones cover more ground than " +
        "the explored map can keep private; TRAVTRACK_EXPLORED_PREPARING: the zone raster is " +
        "still being built in the background. Either way no part of the map is answered",
      content: errorContent,
    },
    403: {
      description: "TRAVTRACK_DISABLED: TravTrack is switched off on this server",
      content: errorContent,
    },
  },
});
