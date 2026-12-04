import { z } from "zod";

/** A route's TravTrack link: the takeover days and, for "Tour aus Track", the minutes. */
export const routeTrackSpanFields = {
  trackSpan: z
    .object({ fromDay: z.string(), toDay: z.string() })
    .nullable()
    .optional()
    .describe("Taken over from TravTrack: the recorded profile days it links back to"),
  trackSpanMs: z
    .object({ fromMs: z.number().int(), untilMs: z.number().int() })
    .nullable()
    .optional()
    .describe(
      'Made with "Tour aus Track" (2.8.0-rc.66): the recorded span to the minute, [fromMs, untilMs)'
    ),
};
