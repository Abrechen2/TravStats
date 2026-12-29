/**
 * Changes of a linked trip held for confirmation (owner, 2026-11-28; `routes/sharing.ts`,
 * `services/sharing/pending/`). Enveloped.
 */

import { z } from "zod";

import { registry } from "../registry";
import { errorContent } from "./shared";
import { pendingDecideSchema, shareChangesModeSchema } from "../../../routes/sharing";
import { SHARE_ENTITY_TYPES } from "../../../schemas/sharing";
import type { ShareEntity } from "../../sharing/shareTypes";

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
const instant = z.string().datetime();
const entityTypes = SHARE_ENTITY_TYPES.filter((t) => t !== "trip") as [
  ShareEntity,
  ...ShareEntity[],
];

const value = z
  .unknown()
  .describe(
    "Display value as in the link preview: `{kind, value}` in the API's time shapes, or a line `{kind: 'line', quality, points, lines}`"
  );

const changeSchema = z.object({
  id: z
    .string()
    .describe("What the per-change endpoints take: the row's id, or `<row id>.<fact group>`"),
  kind: z.enum(["update", "create", "delete"]),
  entityType: z.enum(entityTypes),
  entryId: z.string().nullable().describe("The caller's own entry, when they hold one"),
  label: z.string().nullable().describe('The entry as the inbox names it: "TP571 FRA → LIS"'),
  field: z.string().nullable().describe("update: the fact group, e.g. `departureTime`, `geometry`"),
  here: value.nullable().describe("update: the caller's value now"),
  there: value.nullable().describe("update: the incoming value"),
  exact: z
    .object({ here: z.string(), there: z.string() })
    .nullable()
    .describe("update: both values unrounded, to show when the two would read the same"),
  downgrade: z
    .boolean()
    .describe(
      "Taking it makes the entry worse (filled → empty, drawn → straight, time → date only): pre-unticked, left pending by apply-all"
    ),
  conflict: z
    .boolean()
    .describe(
      "Both sides edited it: show both values; apply takes theirs, reject keeps the caller's"
    ),
  reason: z
    .enum(["deleted", "movedOut"])
    .nullable()
    .describe("delete: why it left the sender's trip"),
  document: z
    .object({ name: z.string().nullable(), format: z.string(), sizeBytes: z.number().int() })
    .nullable()
    .optional()
    .describe(
      "create of a shared document (2026-11-29): what it is. Its bytes are fetched only on apply"
    ),
  entryDay: z
    .string()
    .nullable()
    .optional()
    .describe(
      "create: the earliest day among the entry's facts (`YYYY-MM-DD`), so the inbox can warn when it lies more than 14 days outside the receiving trip's dates"
    ),
});

const itemSchema = z.object({
  id: z.string(),
  tripId: z.string().describe("The caller's own trip of the group"),
  tripName: z.string().nullable(),
  tripStartDay: z
    .string()
    .nullable()
    .optional()
    .describe("The receiving trip's own start (`YYYY-MM-DD`), when it has dates"),
  tripEndDay: z
    .string()
    .nullable()
    .optional()
    .describe("The receiving trip's own end (`YYYY-MM-DD`), when it has dates"),
  actor: z
    .object({ id: z.string(), username: z.string(), displayName: z.string() })
    .nullable()
    .describe("The sender, an account on this server"),
  remoteActor: z
    .object({ displayName: z.string(), origin: z.string(), via: z.string().optional() })
    .nullable()
    .describe("The sender, a person on another server"),
  createdAt: instant,
  updatedAt: instant.describe("Moves when another change joins the item"),
  decidedAt: instant.nullable().describe("Every change decided; the item is history"),
  applied: z.number().int(),
  rejected: z.number().int(),
  changes: z.array(changeSchema).describe("Empty once handled"),
});

const decisionSchema = z.object({
  decided: z.number().int(),
  skipped: z.number().int().describe("Downgrades and deletes apply-all left pending"),
  item: itemSchema.nullable().describe("The item after the decision; null once removed"),
});

const modeSchema = z.object({
  mode: z.enum(["confirm", "auto"]),
  explicit: z.boolean().describe("false: the instance default (confirm) applies"),
});

const idParam = z.object({ id: z.string() });
const changeParam = z.object({ id: z.string(), changeId: z.string() });
const notFound = err("`SHARE_PENDING_NOT_FOUND`: no open item (or change) of the caller");

registry.registerPath({
  method: "get",
  path: "/sharing/pending",
  summary: "Changes other members made to linked trips, held for confirmation",
  description:
    "One item per trip and sender, growing as more changes arrive; a later change to the same fact replaces the earlier value and a create followed by a delete cancels out. A delete is never applied on its own. Open items first (newest change first), then up to 30 handled ones.",
  tags,
  responses: { 200: ok("The items", z.object({ items: z.array(itemSchema) })) },
});

registry.registerPath({
  method: "get",
  path: "/sharing/pending/settings",
  summary: "Whether another member's changes wait for confirmation or apply at once",
  tags,
  responses: { 200: ok("The caller's setting", modeSchema) },
});

registry.registerPath({
  method: "put",
  path: "/sharing/pending/settings",
  summary: "Set „Änderungen geteilter Reisen: erst bestätigen / sofort übernehmen“",
  description: "Changes already held stay held; the setting decides for changes that arrive later.",
  tags,
  request: { body: json(shareChangesModeSchema) },
  responses: { 200: ok("Stored", modeSchema), 400: err("`VALIDATION_ERROR`") },
});

registry.registerPath({
  method: "post",
  path: "/sharing/pending/{id}/apply-all",
  summary: "Take every held change of an item except downgrades and deletes",
  description:
    "Without a body every change but those marked `downgrade` and every `delete` (they stay pending). With `changeIds`, exactly those. A confirmed change is written onto the caller's own copy only and is not sent on; a confirmed delete removes the caller's copy (their own original is unlinked and kept instead).",
  tags,
  request: { params: idParam, body: json(pendingDecideSchema) },
  responses: { 200: ok("Decided", decisionSchema), 404: notFound },
});

registry.registerPath({
  method: "post",
  path: "/sharing/pending/{id}/reject-all",
  summary: "Refuse every held change of an item (or those named); nothing is written",
  tags,
  request: { params: idParam, body: json(pendingDecideSchema) },
  responses: { 200: ok("Decided", decisionSchema), 404: notFound },
});

registry.registerPath({
  method: "post",
  path: "/sharing/pending/{id}/changes/{changeId}/apply",
  summary: "Take one held change, a downgrade included",
  tags,
  request: { params: changeParam },
  responses: { 200: ok("Decided", decisionSchema), 404: notFound },
});

registry.registerPath({
  method: "post",
  path: "/sharing/pending/{id}/changes/{changeId}/reject",
  summary: "Refuse one held change; the caller's value stays",
  tags,
  request: { params: changeParam },
  responses: { 200: ok("Decided", decisionSchema), 404: notFound },
});
