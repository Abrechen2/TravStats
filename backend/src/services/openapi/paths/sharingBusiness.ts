/**
 * Business place visits held back from a linked trip for their author's answer (owner, 2026-12-04;
 * `routes/sharing.ts`, `services/sharing/business/`). Enveloped. Additive for the Companion.
 */

import { z } from "zod";

import { registry } from "../registry";
import { errorContent } from "./shared";
import { businessHoldIdsSchema, businessModeSchema } from "../../../routes/sharing";
import { visitTimesSchema } from "../../../schemas/times";

const tags = ["Sharing"];
const err = (description: string) => ({ description, content: errorContent });
const ok = (description: string, data: z.ZodTypeAny) => ({
  description,
  content: {
    "application/json": { schema: z.object({ success: z.literal(true), data }) },
  },
});
const json = <T extends z.ZodTypeAny>(schema: T) => ({
  content: { "application/json": { schema } },
});
const mode = z
  .enum(["share", "never", "ask"])
  .describe("`share` immer teilen, `never` nie teilen, `ask` fragen (the default)");

const entrySchema = z.object({
  id: z.string().describe("The hold's id, what release / keep-private take"),
  placeVisitId: z.string().describe("The caller's own visit"),
  kind: z
    .enum(["create", "update"])
    .describe("`create`: the group never had it; `update`: a shared visit turned business"),
  placeName: z.string().describe("The caller's own place name; shown only to the caller"),
  times: visitTimesSchema,
});

const tripSchema = z.object({
  tripId: z.string().describe("The caller's own trip of the share group"),
  tripName: z.string(),
  mode,
  count: z
    .number()
    .int()
    .describe(
      'Waiting visits; the notice text uses this count only ("3 geschäftliche Besuche warten auf deine Freigabe")'
    ),
  updatedAt: z.string().datetime().describe("Moves when another visit is held"),
  entries: z.array(entrySchema),
});

registry.registerPath({
  method: "get",
  path: "/sharing/business-holds",
  summary: "The caller's business visits held back from linked trips",
  description:
    "One entry per trip, growing as visits are held; trips with a set choice and nothing waiting follow with `count: 0`. A held visit has no share key: no copy, notice, pending item or federation message names it until it is released. Only the author sees these; visits kept private are not listed.",
  tags,
  responses: { 200: ok("The trips", z.object({ trips: z.array(tripSchema) })) },
});

registry.registerPath({
  method: "post",
  path: "/sharing/business-holds/release",
  summary: "„Freigeben“: share exactly these held visits (and their documents)",
  description:
    "Ids of another account answer like ids that do not exist (`released` counts only what reached a group).",
  tags,
  request: { body: json(businessHoldIdsSchema) },
  responses: {
    200: ok("Released", z.object({ released: z.number().int() })),
    400: err("`VALIDATION_ERROR`"),
  },
});

registry.registerPath({
  method: "post",
  path: "/sharing/business-holds/keep-private",
  summary: "„Privat lassen“: keep these visits off the group; never asked again",
  tags,
  request: { body: json(businessHoldIdsSchema) },
  responses: {
    200: ok("Kept", z.object({ kept: z.number().int() })),
    400: err("`VALIDATION_ERROR`"),
  },
});

const tripParam = z.object({ tripId: z.string() });
const modeResult = z.object({
  mode,
  explicit: z.boolean().describe("false: no choice stored, `ask` applies"),
});

registry.registerPath({
  method: "get",
  path: "/sharing/trips/{tripId}/business-mode",
  summary: "„Geschäftliche Besuche“ for the share group of the caller's trip",
  tags,
  request: { params: tripParam },
  responses: { 200: ok("The choice", modeResult), 404: err("`TRIP_NOT_FOUND`") },
});

registry.registerPath({
  method: "put",
  path: "/sharing/trips/{tripId}/business-mode",
  summary: "Set „Geschäftliche Besuche: immer teilen / nie teilen / fragen“",
  description:
    "`share` releases what is waiting on this trip; `never` drops the waiting questions. Visits kept private stay private.",
  tags,
  request: { params: tripParam, body: json(businessModeSchema) },
  responses: {
    200: ok(
      "Stored",
      modeResult.extend({
        explicit: z.literal(true),
        released: z.number().int().describe("Visits released by switching to `share`"),
      })
    ),
    400: err("`VALIDATION_ERROR`"),
    404: err("`TRIP_NOT_FOUND`"),
  },
});
