import { z } from "zod";

import { registry } from "../registry";
import { errorContent } from "./shared";

/**
 * The per-trip re-cut of the travel-local day (ADR 0004 §8, owner decision 3): a trip that began
 * before the account's cutover can be counted in travel days instead of home-zone days, after a
 * preview. A `recut` row in `day_rule_spans`; undo deletes it.
 */

const tripId = z.object({ id: z.string().uuid() });

const window = z.object({
  fromAt: z.string(),
  untilAt: z.string(),
  zone: z.string(),
  rule: z.enum(["legacy", "local"]),
});

const side = z.object({
  zone: z.string().describe("The zone at the first window's start; empty for a skipped date"),
  windows: z.array(window).describe("Empty = the date is skipped"),
  points: z
    .number()
    .int()
    .describe("TravTrack points in the windows; counted only for a date whose windows change"),
});

const recutDay = z.object({
  date: z.string().describe("`YYYY-MM-DD`"),
  old: side,
  next: side,
  overrideKept: z
    .boolean()
    .describe("The user's source or outlier choice for this date meets a different window"),
});

const preview = z.object({
  tripId: z.string().uuid(),
  fromAt: z.string().describe("Start of the span a `recut` row would cover"),
  untilAt: z.string().describe("End (exclusive) of that span; never past the account's cutover"),
  days: z.array(recutDay),
  changed: z.number().int().describe("Dates whose windows change; 0 = nothing to apply"),
  travtrackCountryDays: z
    .number()
    .int()
    .describe("TravTrack country days now stored around the span; they are re-derived"),
  dawarichRowsStayUtc: z
    .number()
    .int()
    .describe(
      "Country-day rows of other sources (Dawarich) around the span. Their positions were " +
        "discarded by design, so they cannot be re-derived and stay UTC days, also inside a re-cut trip"
    ),
  fingerprint: z.string().describe("Send it back with `dryRun: false`; a changed state refuses it"),
});

const body = z.discriminatedUnion("dryRun", [
  z.object({ dryRun: z.literal(true) }),
  z.object({
    dryRun: z.literal(false),
    fingerprint: z.string().min(1).max(64).describe("From the preview the user confirmed"),
  }),
]);

const notFound = {
  description: "`code` TRIP_NOT_FOUND: not the caller's trip",
  content: errorContent,
};

registry.registerPath({
  method: "post",
  path: "/trips/{id}/day-rule/recut",
  summary: "Preview or apply the travel-local re-cut of a trip",
  description:
    "Owner of the trip only (a recipient of a shared trip gets 404; the rule is never shared). " +
    "`dryRun: true` answers the diff and writes nothing. `dryRun: false` with the preview's " +
    "`fingerprint` inserts the span and answers 202; a stale fingerprint answers 409 " +
    "`RECUT_STALE`; an empty diff answers 200 `{changed: 0}` and writes nothing. 409 " +
    "`RECUT_NOT_APPLICABLE` when the trip is already counted in travel days.",
  tags: ["TravTrack"],
  request: {
    params: tripId,
    body: { content: { "application/json": { schema: body } }, required: true },
  },
  responses: {
    200: {
      description: "The preview (dryRun), or an empty diff (`{changed: 0}`, nothing written)",
      content: {
        "application/json": { schema: z.union([preview, z.object({ changed: z.literal(0) })]) },
      },
    },
    202: {
      description: "Applied; the days are re-derived by the paced projections",
      content: { "application/json": { schema: z.object({ changed: z.number().int() }) } },
    },
    404: notFound,
    409: {
      description: "`code` RECUT_STALE, RECUT_NOT_APPLICABLE, RECUT_NO_SPAN or RECUT_TOO_LONG",
      content: errorContent,
    },
  },
});

registry.registerPath({
  method: "delete",
  path: "/trips/{id}/day-rule/recut",
  summary: "Undo the travel-local re-cut of a trip",
  description:
    "Deletes the trip's `recut` span and re-derives its days. Works for a trip that has since " +
    "been deleted (its span stays until undone).",
  tags: ["TravTrack"],
  request: { params: tripId },
  responses: {
    200: {
      description: "Undone",
      content: { "application/json": { schema: z.object({ removed: z.number().int() }) } },
    },
    404: {
      description: "`code` RECUT_NOT_FOUND: no re-cut is applied to the trip",
      content: errorContent,
    },
  },
});
