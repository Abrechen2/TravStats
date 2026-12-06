import { z } from "zod";

/** Counts the Companion's hero tile reads from the server (S1c). */
export const heroCountFields = {
  railStations: z
    .number()
    .int()
    .nullable()
    .describe(
      "DISTINCT stations (code, else name) of the counted rail rides, `?year=` the year they " +
        "left in on their station's calendar; null when no counted ride is in scope"
    ),
  delayedFlights: z
    .number()
    .int()
    .nullable()
    .describe(
      "Countable flights that were not on time: a recorded delay of 15 minutes or more (the " +
        "`/stats/punctuality` rule); null when no counted flight carries a delay figure"
    ),
};
