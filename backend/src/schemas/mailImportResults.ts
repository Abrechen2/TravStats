/** Request bodies of the mail import results (spec 2026-11-30-mail-import-results). */
import { z } from "zod";

import { DISMISS_REASONS } from "../services/mailIntake/classify/rules";
import { RESULT_STATES } from "../services/mailIntake/results/view";

const ids = z.array(z.string().uuid()).max(500);

export const importJobBodySchema = z
  .strictObject({
    mailIds: ids.optional(),
    candidateIds: ids.optional(),
    all: z.boolean().optional(),
  })
  .refine((b) => b.all === true || (b.mailIds?.length ?? 0) + (b.candidateIds?.length ?? 0) > 0, {
    message: "Name at least one mail or candidate, or all",
  });

export const pageQuerySchema = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  state: z.enum(RESULT_STATES).optional(),
});

export const jobParamsSchema = z.strictObject({ jobId: z.string().uuid() });
export const resultParamsSchema = z.strictObject({ resultId: z.string().uuid() });

export const createBodySchema = z
  .strictObject({
    tripId: z.string().uuid().optional(),
    newTrip: z.strictObject({ name: z.string().trim().min(1).max(200) }).optional(),
  })
  .refine((b) => !(b.tripId && b.newTrip), { message: "Name a trip or a new trip, not both" });

export const assignBodySchema = z.strictObject({
  entryId: z.string().uuid(),
  entryType: z
    .enum([
      "flight",
      "lodgingStay",
      "cruise",
      "railJourney",
      "rentalBooking",
      "busJourney",
      "ferryJourney",
    ])
    .optional(),
});

export const dismissResultBodySchema = z.strictObject({
  reason: z.enum(DISMISS_REASONS).optional(),
});

export const emptyBodySchema = z.strictObject({});

export const undoBodySchema = z.strictObject({ undoToken: z.string().uuid() });

// ---- responses (OpenAPI) -----------------------------------------------------------------------

const entryRefSchema = z.object({
  type: z.string(),
  id: z.string(),
  parentId: z.string().optional(),
  label: z.string().nullable().optional(),
});

export const resultViewSchema = z.object({
  resultId: z.string().uuid(),
  runId: z.string().nullable(),
  mailId: z.string().nullable(),
  candidateId: z.string().nullable(),
  receivedAt: z.string().nullable(),
  from: z.string().nullable(),
  subject: z.string().nullable(),
  state: z.enum(RESULT_STATES),
  kind: z.string().nullable(),
  provider: z.string().nullable(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  label: z.string().nullable(),
  bookingReference: z.string().nullable(),
  payload: z
    .unknown()
    .describe("The parser's body for this mail (the /email-parse shape), or null"),
  existingEntry: entryRefSchema.nullable(),
  candidates: z.array(entryRefSchema.extend({ reason: z.string() })),
  suggestedTrips: z.array(z.object({ id: z.string(), name: z.string(), reason: z.string() })),
  documentId: z.string().nullable(),
  allowedActions: z.array(
    z.enum(["attach", "create", "assign", "applyUpdate", "applyCancellation", "dismiss", "retry"])
  ),
  error: z.object({ code: z.string(), retryable: z.boolean() }).nullable(),
  change: z
    .object({
      intent: z.enum(["change", "cancellation"]),
      target: entryRefSchema,
      fields: z.array(
        z.object({ field: z.string(), before: z.string().nullable(), after: z.string().nullable() })
      ),
      summary: z.string(),
    })
    .nullable(),
  resolution: z
    .object({
      action: z.string(),
      at: z.string(),
      auto: z.boolean(),
      entry: entryRefSchema.nullable(),
      undoToken: z.string().nullable(),
      dismissReason: z.string().nullable(),
    })
    .nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const runViewSchema = z.object({
  jobId: z.string().uuid(),
  status: z.enum(["running", "succeeded", "failed"]),
  done: z.number().int(),
  total: z.number().int(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  error: z.string().nullable(),
});

export const runStartedSchema = z.object({ jobId: z.string().uuid(), total: z.number().int() });
export const runResultsSchema = z.object({
  run: runViewSchema,
  items: z.array(resultViewSchema),
  nextCursor: z.string().nullable(),
});
export const resultListSchema = z.object({
  items: z.array(resultViewSchema),
  nextCursor: z.string().nullable(),
  /** Mails "Alle auswerten" would read that have neither an open nor a resolved result. */
  unevaluatedCount: z.number().int(),
});
export const mailViewSchema = z.object({
  subject: z.string().nullable(),
  from: z.string().nullable(),
  date: z.string().nullable(),
  text: z.string(),
  /** A sanitised, self-contained HTML document: show it only in a sandboxed iframe. */
  html: z.string().optional(),
});
export const resultAnswerSchema = z.object({ result: resultViewSchema });
export const actionAnswerSchema = z.object({
  result: resultViewSchema,
  entry: entryRefSchema.nullable(),
  undoToken: z.string().nullable(),
});
