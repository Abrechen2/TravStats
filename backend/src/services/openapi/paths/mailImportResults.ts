/**
 * Mail import results: the import without a proposal step.
 * Spec: docs/superpowers/specs/2026-11-30-mail-import-results.md.
 */
import type { ZodType } from "zod";

import { registry } from "../registry";
import {
  actionAnswerSchema,
  assignBodySchema,
  createBodySchema,
  dismissResultBodySchema,
  importJobBodySchema,
  jobParamsSchema,
  pageQuerySchema,
  mailViewSchema,
  resultAnswerSchema,
  resultListSchema,
  resultParamsSchema,
  runResultsSchema,
  runStartedSchema,
  undoBodySchema,
} from "../../../schemas/mailImportResults";
import { errorContent } from "./shared";

const tags = ["Mail intake"];
const json = (schema: ZodType) => ({ "application/json": { schema } });

const ERRORS = {
  400: { description: "VALIDATION_FAILED", content: errorContent },
  404: {
    description:
      "MAIL_RESULT_NOT_FOUND, MAIL_IMPORT_RUN_NOT_FOUND, MAIL_RESULT_NOTHING_TO_DO, " +
      "MAIL_SOURCE_NOT_FOUND, MAIL_RESULT_ENTRY_NOT_FOUND, TRIP_NOT_FOUND or MAIL_UNDO_NOT_FOUND",
    content: errorContent,
  },
  409: {
    description:
      "MAIL_IMPORT_RUNNING (with jobId), MAIL_INTAKE_OFF, MAIL_RESULT_ACTION_NOT_ALLOWED, " +
      "MAIL_RESULT_RESOLVED, ALREADY_RECORDED (with entry), MAIL_RESULT_STALE (apply-update / " +
      "apply-cancellation: the entry changed since the evaluation; the result then carries the " +
      "fresh `change`), MAIL_DOCUMENT_GONE or MAIL_UNDO_STALE",
    content: errorContent,
  },
};

function path(
  method: "get" | "post",
  route: string,
  summary: string,
  description: string,
  response: ZodType,
  extra: { params?: ZodType; query?: ZodType; body?: ZodType; status?: 200 | 202 } = {}
) {
  registry.registerPath({
    method,
    path: `/mail-intake${route}`,
    summary,
    description,
    tags,
    request: {
      ...(extra.params ? { params: extra.params as never } : {}),
      ...(extra.query ? { query: extra.query as never } : {}),
      ...(extra.body ? { body: { content: json(extra.body) } } : {}),
    },
    responses: {
      [extra.status ?? 200]: { description: summary, content: json(response) },
      ...ERRORS,
    },
  });
}

path(
  "post",
  "/import-jobs",
  "Evaluate mails into import results",
  "One mail, several, or `all` (every open scan candidate and open inbox mail). Answers the " +
    "job at once; progress counts mails. One run per account at a time.",
  runStartedSchema,
  { body: importJobBodySchema, status: 202 }
);
path(
  "get",
  "/import-jobs/{jobId}/results",
  "A run's progress and its results as they finish",
  "Oldest first; poll with `nextCursor` to receive only the results finished since.",
  runResultsSchema,
  { params: jobParamsSchema, query: pageQuerySchema }
);
path(
  "get",
  "/results",
  "The account's open import results",
  "Not resolved and not dismissed, newest first. Auto-attached results are resolved. " +
    '`unevaluatedCount`: the mails "Alle auswerten" would read that have no result yet.',
  resultListSchema,
  { query: pageQuerySchema }
);
path(
  "get",
  "/results/{resultId}",
  "One import result",
  "The result with its state, matches and allowed actions.",
  resultAnswerSchema,
  { params: resultParamsSchema }
);
path(
  "get",
  "/results/{resultId}/mail",
  "The original mail of an import result",
  "Subject, sender, date and text of the kept original; `html` is sanitised (no scripts, " +
    "forms, frames or remote content) and must still be shown in a sandboxed iframe only. " +
    "404 MAIL_RESULT_NOT_FOUND for another account's result, MAIL_DOCUMENT_GONE (404 without a kept mail, 409 when its file is gone).",
  mailViewSchema,
  { params: resultParamsSchema }
);
path(
  "post",
  "/results/undo",
  "Undo a result's latest action",
  "Single-use token; the result returns to its open state. Undoing a create of an entry " +
    "edited since deletes nothing (MAIL_UNDO_STALE).",
  resultAnswerSchema,
  { body: undoBodySchema }
);

const actions: Array<[string, string, string, ZodType | undefined]> = [
  [
    "attach",
    "File the mail with its entry",
    "Adds the document only; never changes the entry.",
    undefined,
  ],
  [
    "create",
    "Create the entry from the mail",
    "Flight, lodging, rail, rental, cruise, ferry and place (activity: a place with its visit). " +
      "Re-checks the match first: an entry recorded since answers ALREADY_RECORDED and nothing " +
      "is created. A reading the server cannot finish alone (a station without a position, " +
      "several bookings in one mail) answers MAIL_RESULT_ACTION_NOT_ALLOWED naming the field.",
    createBodySchema,
  ],
  [
    "assign",
    "File the mail with an entry the user picked",
    "One of `candidates`, or any own entry.",
    assignBodySchema,
  ],
  [
    "apply-update",
    "Write a change mail's fields onto its entry",
    "Files the mail as well. 409 MAIL_RESULT_STALE when the entry changed since the evaluation " +
      "(nothing is written; read the result again for the fresh `change`).",
    undefined,
  ],
  [
    "apply-cancellation",
    "Cancel the entry a cancellation mail names",
    "Files the mail as well. 409 MAIL_RESULT_STALE when the entry changed since the evaluation " +
      "(nothing is written; read the result again for the fresh `change`).",
    undefined,
  ],
  [
    "dismiss",
    "Dismiss a result",
    "Hides it and its inbox card; a reason teaches a sender rule.",
    dismissResultBodySchema,
  ],
];
for (const [action, summary, description, body] of actions) {
  path(
    "post",
    `/results/{resultId}/${action}`,
    summary,
    `${description} Idempotent.`,
    actionAnswerSchema,
    {
      params: resultParamsSchema,
      ...(body ? { body } : {}),
    }
  );
}
path(
  "post",
  "/results/{resultId}/retry",
  "Read a result's mail again",
  "Starts a run over this one mail.",
  runStartedSchema,
  { params: resultParamsSchema, status: 202 }
);
