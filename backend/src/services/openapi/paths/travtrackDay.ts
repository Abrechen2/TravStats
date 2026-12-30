import { z } from "zod";

import { registry } from "../registry";
import { errorContent } from "./shared";
import { travTrackDayQuerySchema, travTrackExportQuerySchema } from "../../../schemas/travtrack";
import { GAP_REASONS } from "../../travtrack/limits";
import { DOMAIN_KEYS } from "../../../shared/domains";
import { legSchema, pointDetailSchema, stopSchema } from "./travtrackLegs";
import { bridgeSchema, daySourceSummarySchema } from "./travtrackDaySources";

/**
 * TravTrack's day view and export (TravTrack plan T6). Beside `travtrack.ts`,
 * which carries capture, points, summary and zones.
 */

const disabled = {
  description: "TRAVTRACK_DISABLED: TravTrack is switched off on this server",
  content: errorContent,
};

const span = { fromMs: z.number().int(), untilMs: z.number().int() };

const storedPoint = z
  .tuple([z.number().int(), z.number(), z.number(), z.number().nullable()])
  .describe("`[tMs, lat, lon, accuracyM]`");

const ZONE_SOURCES = [
  "device",
  "flight",
  "land",
  "entry",
  "ship",
  "carried",
  "nautical",
  "home",
] as const;

export const dayWindowSchema = z.object({
  fromAt: z.string().describe("Start instant, ISO 8601 UTC, inclusive"),
  untilAt: z.string().describe("End instant, ISO 8601 UTC, exclusive"),
  zone: z.string().describe("The IANA zone the date was cut in over this window"),
  rule: z
    .enum(["legacy", "local"])
    .describe("The cut: before the account's cutover or travel-local"),
});

const day = z.object({
  date: z.string().describe("The day asked for, `YYYY-MM-DD`"),
  zone: z
    .string()
    .describe(
      "The zone at the first window's start: where the person was (ADR 0004), the profile " +
        "zone before the account's cutover"
    ),
  zoneSource: z
    .enum(ZONE_SOURCES)
    .describe("Why that zone: the chain's winning source (device, flight, land, entry, …, home)"),
  windows: z
    .array(dayWindowSchema)
    .describe(
      "The day's instants, ascending. Several when the clock went back past midnight, empty " +
        "when the date was skipped (a westward date-line crossing)"
    ),
  zoneChanges: z
    .array(z.object({ at: z.string(), from: z.string(), to: z.string() }))
    .describe("Where the zone changed inside the windows"),
  dayRule: z
    .enum(["legacy", "local", "mixed"])
    .describe("The rule the windows were cut by; `mixed` on the day of a cutover or re-cut seam"),
  segments: z
    .array(z.array(storedPoint))
    .describe("Stretches cut at gaps, deleted spans and reported pauses; privacy-cut"),
  pointIds: z
    .array(z.array(z.string()))
    .describe(
      "The stored point of each vertex, aligned with `segments` — what " +
        "`DELETE /travtrack/points/{id}` names"
    ),
  pointDetails: z
    .array(z.array(pointDetailSchema))
    .describe(
      "The phone's speed, altitude and movement class of each vertex, aligned with `segments`"
    ),
  legs: z
    .array(legSchema)
    .describe("The day's journeys, ordered by `fromMs`, from the privacy-safe segments only"),
  stops: z.array(stopSchema).describe("The dwells between legs; never one inside a privacy zone"),
  coverage: z
    .array(
      z.object({
        ...span,
        state: z.enum(["recorded", "noData", "deleted", "phonePaused", "entry", "stationary"]),
        place: z
          .object({
            id: z.string(),
            kind: z.enum(["home", "work", "custom", "place"]),
            name: z.string(),
            lat: z.number(),
            lon: z.number(),
          })
          .optional()
          .describe(
            "On `stationary` only: the known place both ends of the silence lie in. Inferred, " +
              "no points were recorded."
          ),
        why: z
          .enum(["openEnd", "differentPlaces", "outsidePlaces", "contradicted"])
          .optional()
          .describe("On `noData` only: why standing still did not explain the silence"),
        entry: z
          .object({ domain: z.string(), id: z.string() })
          .optional()
          .describe("On `entry` only: the logbook entry that explains the silence"),
      })
    )
    .describe(
      "The whole day in consecutive pieces. A privacy zone is never a state of its own: " +
        "an hour inside one reads as noData. A noData stretch a logbook entry (flight, rail, bus, " +
        "ferry, a lodging night …) covers is `entry` for that part; one spent at a known place " +
        "(home first, fixed places, accepted stay places) is `stationary`, inferred."
    ),
  context: z
    .array(
      z.object({
        ...span,
        kind: z
          .enum([...DOMAIN_KEYS, "trip", "home", "suggestion", "movement", "stationary"])
          .describe(
            "A domain's entry (every domain with an entry-window adapter), a trip, time at " +
              "home, an open TravTrack question, or a moving stretch no entry covers"
          ),
        id: z
          .string()
          .nullable()
          .describe("The entry, trip or question; null for home and movement"),
        label: z.string().describe("The record's own name; empty when it has none"),
        href: z
          .string()
          .nullable()
          .describe("The web path the label opens: the entry's page or the question's inbox card"),
        anchor: z
          .object({ lat: z.number(), lon: z.number() })
          .nullable()
          .describe(
            "Where the label sits on the map: the record's own pin or the first privacy-safe " +
              "vertex of its stretch; null rather than a point inside a privacy circle"
          ),
        unlabelled: z
          .boolean()
          .describe("A moving stretch (≥ 2 km) no entry covers; never carries a guessed mode"),
        suggestion: z.enum(["stay", "journey"]).optional().describe("On a `suggestion`: which"),
        inferred: z
          .literal(true)
          .optional()
          .describe(
            "On `stationary`: no points were recorded; presence inferred from standing still"
          ),
        symbol: z
          .object({ category: z.string(), listIcon: z.string().nullable() })
          .optional()
          .describe(
            "On a place visit (`poi`): the place's category and the icon of a list holding it, " +
              "which the track map draws as the visit's marker"
          ),
      })
    )
    .describe(
      "What TravStats knows of the day, from its own records: every visible domain's entries, " +
        "trips, stretches within 300 m of home, the open TravTrack questions and the unlabelled " +
        "moving stretches"
    ),
  homeSuggestion: z
    .object({ lat: z.number(), lon: z.number(), fromMs: z.number(), untilMs: z.number() })
    .nullable()
    .describe(
      "No home is known and a silence began and ended at this spot: offer it as the home " +
        "(the existing home setting is where it is written)"
    ),
  pointCount: z.number().int(),
  truncated: z.boolean().describe("More points than one day answer carries"),
  omitted: z
    .object({
      privacyZone: z.number().int().describe("Stored fixes the privacy cut hid"),
      implausible: z
        .number()
        .int()
        .describe(
          "Fixes left out as implausible (coarse, null island); `includeImplausible=1` draws them"
        ),
      sourceExcluded: z
        .number()
        .int()
        .describe("Fixes left out by the best-source resolution: another source, or an outlier"),
    })
    .describe(
      "Why a day may show fewer points than were stored: counts only, never a position. With " +
        '`pointCount` 0 they tell "nothing recorded" from "recorded but not drawn"'
    ),
  sources: daySourceSummarySchema,
  estimated: z
    .array(
      z.object({
        ...span,
        from: z.tuple([z.number(), z.number()]),
        to: z.tuple([z.number(), z.number()]),
      })
    )
    .describe("Long silences drawn dashed as estimated; never counted"),
  bridgeLines: z
    .array(bridgeSchema.extend({ coordinates: z.array(z.array(z.number())) }))
    .describe("Jumps and gaps a logged entry explains, drawn with the entry's line `[lon, lat]`"),
  cleanup: z
    .object({
      smoothing: z.object({
        eligible: z
          .boolean()
          .describe(
            "A source the day draws from scores below `threshold` (only such stretches are smoothed)"
          ),
        on: z.boolean(),
        from: z.enum(["day", "global"]).describe("This day's own choice, or the account default"),
        global: z.boolean().describe("The account-wide default; off unless switched on"),
        threshold: z.number(),
      }),
      smoothed: z
        .array(z.array(z.tuple([z.number(), z.number(), z.number(), z.number().nullable()])))
        .nullable()
        .describe(
          "Drawing-only: `segments` with the low-scoring stretches through a speed-gated moving median, labelled 'geglättet'; null while off or not eligible. `segments` stay the raw read"
        ),
      collapse: z
        .object({
          eligible: z
            .boolean()
            .describe(
              "Cleaning up this day would shorten its line noticeably (or it is cleaned up)"
            ),
          on: z.boolean(),
        })
        .describe("'Clean up' of a day at one place; PUT /travtrack/cleanup/collapse"),
      collapsed: z
        .array(z.array(z.tuple([z.number(), z.number(), z.number(), z.number().nullable()])))
        .nullable()
        .describe(
          "`segments` with every stay (chain rule radius and duration) drawn on one spot, same shape; null while off. While on, `legs`, `stops`, `smoothed` and the month and range kilometres are built on it. `segments` stay the raw read"
        ),
      matched: z
        .array(
          z.object({
            id: z.string(),
            ...span,
            lines: z.array(z.array(z.tuple([z.number(), z.number()]))),
            confidence: z.number(),
            provider: z.string(),
          })
        )
        .describe(
          "Stretches matched to roads ('an Straßen angepasst'), `[lon, lat]`, privacy-cut on the way out; DELETE /travtrack/cleanup/match/{id} undoes one"
        ),
    })
    .describe("The optional cleanup of a sparse or noisy day (raw points never change)"),
});

registry.registerPath({
  method: "get",
  path: "/travtrack/day",
  summary: "One day of the TravTrack history",
  description:
    "On the travel-local day (ADR 0004; the profile clock before the account's cutover): the lines, what the phone did and did not record, and the day " +
    "labelled from TravStats — its entries, trips, home stretches, open TravTrack questions and " +
    "the moving stretches no entry covers. Only while TravTrack is on.",
  tags: ["TravTrack"],
  request: { query: travTrackDayQuerySchema },
  responses: {
    200: { description: "The day", content: { "application/json": { schema: day } } },
    400: { description: "VALIDATION_FAILED: not a day", content: errorContent },
    403: disabled,
  },
});

const currentZone = z
  .object({
    zone: z.string().describe("The IANA zone the person is in now"),
    source: z.enum(ZONE_SOURCES).describe("Why: the chain's winning source"),
    since: z
      .string()
      .nullable()
      .describe("When this zone began, if the server can tell; null otherwise"),
    today: z.string().describe("The calendar date on that zone's wall, `YYYY-MM-DD`"),
    homeZone: z.string().describe("The home zone in force now"),
  })
  .openapi("CurrentZone");

registry.registerPath({
  method: "get",
  path: "/time/current-zone",
  summary: "The zone the person is in now, and today's date there",
  description:
    "ADR 0004. The optional header `X-Client-Zone` (the device's zone now) is source 1 for " +
    "this response's display fields only; it is never stored and no status reads it.",
  tags: ["TravTrack"],
  responses: {
    200: {
      description: "The current zone",
      content: { "application/json": { schema: currentZone } },
    },
  },
});

const exportJson = z.object({
  version: z.literal(1),
  origin: z.literal("travtrack"),
  from: z.string(),
  to: z.string(),
  coverage: z
    .enum(["complete", "truncated"])
    .describe("truncated: more points than one export carries; ask again from `next`"),
  next: z.string().nullable().describe("The first instant left out, or null"),
  cursor: z
    .string()
    .nullable()
    .describe("The last point given, `<tMs>:<seq>`, where the next part continues; or null"),
  points: z.array(
    z.object({
      t: z.string(),
      lat: z.number(),
      lon: z.number(),
      accuracy: z.number().nullable(),
      altitude: z.number().nullable(),
      speed: z.number().nullable(),
      course: z.number().nullable(),
      deviceId: z.string().nullable(),
      purpose: z.enum(["everyday", "flight", "trip"]),
      segment: z.number().int().describe("Index of the stretch the point belongs to"),
    })
  ),
  gaps: z.array(
    z.object({
      from: z.string(),
      to: z.string(),
      reason: z.enum(GAP_REASONS),
      deviceId: z.string(),
    })
  ),
  deletedRanges: z.array(z.object({ from: z.string(), to: z.string() })),
});

registry.registerPath({
  method: "get",
  path: "/travtrack/export",
  summary: "A span of the TravTrack history as a file",
  description:
    "GPX 1.1 (one `<trkseg>` per stretch) or TravTrack's JSON, privacy-cut, as an attachment. " +
    "Headers `X-TravTrack-Origin`, `X-TravTrack-Coverage` and, when truncated, " +
    "`X-TravTrack-Next`, `X-TravTrack-Until` and `X-TravTrack-Cursor`: the rest is " +
    "`?from=<Next>&to=<Until>&cursor=<Cursor>` (the cursor is the last point given, by " +
    "time and order, so points sharing an instant are neither repeated nor lost). " +
    "Reachable with TravTrack off while the account holds data.",
  tags: ["TravTrack"],
  request: { query: travTrackExportQuerySchema },
  responses: {
    200: {
      description: "The file",
      content: {
        "application/json": { schema: exportJson },
        "application/gpx+xml": { schema: z.string() },
      },
    },
    400: {
      description:
        "VALIDATION_FAILED, or TRAVTRACK_EXPORT_TOO_LONG: more than 366 days in one request",
      content: errorContent,
    },
    403: disabled,
  },
});
