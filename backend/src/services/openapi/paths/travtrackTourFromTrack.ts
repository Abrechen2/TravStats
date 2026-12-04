import { z } from "zod";

import { registry } from "../registry";
import { errorContent } from "./shared";
import { tourRoute } from "./tours";
import { tourFromTrackBodySchema } from "../../../schemas/tourFromTrack";
import { LEG_MODES } from "../../travtrack/legs/types";

/**
 * "Tour aus Track" (spec 2026-12-03-tour-from-track, server 2.8.0-rc.66): a
 * recorded ride becomes one tour or roadtrip — the dialog's pre-fill and the
 * write.
 */

const tags = ["TravTrack"];
const json = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });
const failure = { description: "Failure with a stable `code` and `reason`", content: errorContent };
const span = z.object({ fromMs: z.number().int(), untilMs: z.number().int() });

registry.registerPath({
  method: "get",
  path: "/travtrack/tour-from-track/suggest",
  summary: "The span a tour from the recorded track opens with",
  description:
    "Either `day` (and optionally `aroundMs`, the stop or leg tapped) or `fromMs` with `toHome=1`. " +
    "For a day: every same-day outing from the confirmed residence and back (`outings`), and `span` " +
    "pre-filled with the outing holding `aroundMs`, else the longest one (`source` `home`); without " +
    "an outing, between the two longest standstills (`standstill`) or the whole recording (`day`). " +
    "`toHome` reads the end as the first return home after `fromMs`, up to three days on. Read from " +
    "the privacy-safe fixes: a zone around home moves the start and end to its edge " +
    "(`privacyCut`). Reads only. Failures answer `TRAVTRACK_TOUR_SUGGEST_FAILED` (422) with " +
    "`reason` `noHome` | `noReturnHome` | `noPoints` | `truncated`.",
  tags,
  request: {
    query: z.object({
      day: z.string().optional(),
      aroundMs: z.number().int().optional(),
      fromMs: z.number().int().optional(),
      toHome: z.literal("1").optional(),
    }),
  },
  responses: {
    200: {
      description: "The pre-fill",
      content: json(
        z.object({
          zone: z.string().describe("The profile zone the day is read on"),
          span: span.nullable(),
          source: z.enum(["home", "standstill", "day"]).nullable(),
          outings: z.array(
            z.object({
              fromMs: z.number().int(),
              untilMs: z.number().int(),
              farthestKm: z.number(),
            })
          ),
          home: z.boolean().describe("A confirmed residence was there to read home from"),
          privacyCut: z
            .boolean()
            .describe("A privacy zone covers home: the line starts at its edge"),
          vehicleHint: z
            .enum(["motorcycle"])
            .nullable()
            .describe("Preselected vehicle: a ride from home reads as a motorcycle tour"),
          kind: z
            .enum(["tour", "roadtrip"])
            .nullable()
            .describe(
              "What the span would become: one profile day a tour, across a night a roadtrip"
            ),
          openEnded: z
            .boolean()
            .describe(
              "The ride left home on this day and no return home was found within 14 days: " +
                "`span.untilMs` is only the end of the day (kind `roadtrip`), for the user to move. " +
                "Additive; false for every other answer."
            ),
        })
      ),
    },
    400: failure,
    422: failure,
  },
});

registry.registerPath({
  method: "post",
  path: "/travtrack/tour-from-track",
  summary: "Make a tour or roadtrip from a recorded span",
  description:
    "One transaction: a route of kind `tour` (span inside one profile day) or `roadtrip` (across a " +
    "night) with the minute-exact span (`trackSpanMs`), every station of the roadtrip preview as a " +
    "station (never a place visit) with its recorded line as a `recorded` leg, one " +
    "`travtrack` track row cut from the privacy-safe points (so the tour reads as recorded: " +
    "distance, climb, moving time), and the vehicle as " +
    "ONE TravTrack mode correction over the span (`legMode`; `other` sets none). A span another " +
    "route already holds is refused with 409 `TOUR_FROM_TRACK_OVERLAP` (`routeId`, `kind`); a span " +
    "no route can be built from with `TRAVTRACK_ROADTRIP_PREVIEW_FAILED` and its `reason`.",
  tags,
  request: { body: { content: json(tourFromTrackBodySchema) } },
  responses: {
    201: {
      description: "The route made",
      content: json(
        z.object({
          route: tourRoute,
          kind: z.enum(["tour", "roadtrip"]),
          legMode: z.enum(LEG_MODES).nullable().describe("The mode set over the span"),
        })
      ),
    },
    400: failure,
    409: failure,
    422: failure,
  },
});
