/**
 * Zone completion (spec 2026-12-11-zone-completeness, job 2): the dry run of the caller's entries
 * without a place zone, its one inbox card, the confirmation bound to the shown rows, the undo,
 * and the background-task state.
 */

import { z } from "zod";

import { registry } from "../registry";
import { errorContent } from "./shared";

const tags = ["Zone completion"];

const cardRow = z.object({
  id: z.string().describe("The run's row: what a pick in `choices` names"),
  rowId: z.string(),
  status: z.string(),
  zoneSource: z.string().nullable().describe("`chosen` once written with the account's pick"),
  options: z
    .array(
      z.object({
        key: z.string(),
        zone: z.string(),
        gap: z.enum(["earlier", "later"]).nullable(),
        flight: z
          .object({
            departure: z.string(),
            arrival: z.string(),
            minutes: z.number().int().nonnegative(),
          })
          .optional(),
        reading: z.enum(["wall", "utc"]).nullable(),
        fold: z
          .enum(["earlier", "later"])
          .nullable()
          .optional()
          .describe(
            "A wall reading in the repeated autumn hour: which occurrence of the clock it writes (first = earlier offset). Null otherwise"
          ),
        sample: z
          .object({ before: z.string().nullable(), after: z.string().nullable() })
          .nullable(),
      })
    )
    .describe("The answers the account may pick; never one by default"),
  evidence: z
    .record(z.string(), z.unknown())
    .nullable()
    .describe("A legacy-tagged flight's two readings, distance and original documents"),
  domain: z.string(),
  part: z.string().describe("dep | arr | start | end | row | semantics"),
  classification: z.string(),
  zone: z.string().nullable(),
  candidates: z.array(z.string()).describe("The zones a border conflict offers"),
  sample: z.object({ before: z.string().nullable(), after: z.string().nullable() }).nullable(),
  link: z.string().nullable(),
});

const counts = z.object({
  domains: z.record(
    z.string(),
    z.object({ write: z.number(), report: z.number(), ask: z.number() })
  ),
  exceptions: z.record(z.string(), z.number()),
});

const card = z
  .object({
    run: z.object({
      id: z.string(),
      status: z.string(),
      createdAt: z.string(),
      tzdata: z.string().nullable(),
      resolver: z.string(),
      total: z.number(),
      done: z.number(),
      applied: z.number(),
      skipped: z.number(),
      error: z.string().nullable(),
    }),
    counts,
    unseenChoices: z
      .number()
      .describe(
        "Offered entries with a default answer that the card does not list (a section lists 500 at most); a confirmation leaves them alone unless it sends `includeUnseen`"
      ),
    confirmToken: z.string().nullable().describe("Echo it to confirm exactly these rows"),
    samples: z.array(cardRow),
    sections: z.record(z.string(), z.object({ count: z.number(), rows: z.array(cardRow) })),
  })
  .nullable();

const state = z.object({
  id: z.literal("zoneCompletion"),
  kind: z.literal("recurring"),
  status: z.enum(["idle", "pending", "running", "done", "failed", "needsConfirmation"]),
  progress: z.object({ done: z.number(), total: z.number() }).nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  etaSeconds: z.number().nullable(),
  summary: z
    .object({
      runId: z.string(),
      runStatus: z.string(),
      writes: z.number(),
      reports: z.number(),
      asks: z.number(),
      applied: z.number(),
      skipped: z.number(),
    })
    .nullable(),
  actionPath: z.string(),
});

const ok = <T extends z.ZodTypeAny>(data: T, description: string) => ({
  description,
  content: { "application/json": { schema: z.object({ success: z.literal(true), data }) } },
});

const runParams = z.object({ id: z.string().uuid() });

registry.registerPath({
  method: "get",
  path: "/zone-completion/card",
  summary: "The zone-completion inbox card",
  description: "The open dry run (or a recently applied run with its undo); null when none.",
  tags,
  responses: { 200: ok(card, "The card, or null") },
});

registry.registerPath({
  method: "get",
  path: "/zone-completion/state",
  summary: "The zone completion as a background task",
  tags,
  responses: { 200: ok(state, "The task state") },
});

registry.registerPath({
  method: "post",
  path: "/zone-completion/dry-run",
  summary: "Look again: a new dry run replaces the open card",
  description: "Writes no entry. `RUN_BUSY` while a run is being applied or undone.",
  tags,
  responses: {
    200: ok(card, "The new card"),
    409: { description: "`RUN_BUSY`", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/zone-completion/runs/{id}/confirm",
  summary: "Apply exactly the rows the card showed",
  description:
    "The token binds the confirmation to the shown rows and values. Each entry is written only " +
    "while it is unchanged since the dry run and its zone is still empty; the rest is skipped.",
  tags,
  request: {
    params: runParams,
    body: {
      content: {
        "application/json": {
          schema: z.object({
            token: z.string(),
            choices: z
              .record(z.string(), z.string())
              .optional()
              .describe(
                "Run row id → the key of the picked answer; unpicked entries stay as they are"
              ),
            includeUnseen: z
              .boolean()
              .optional()
              .describe("Also take the default answer of the entries the card did not list"),
          }),
        },
      },
    },
  },
  responses: {
    202: ok(state, "Started in the background"),
    400: { description: "`INVALID_CHOICE`", content: errorContent },
    404: { description: "`RUN_NOT_FOUND`", content: errorContent },
    409: {
      description: "`RUN_NOT_OPEN`, `CONFIRM_TOKEN_MISMATCH`, `NOTHING_TO_WRITE`",
      content: errorContent,
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/zone-completion/runs/{id}/undo",
  summary: "Restore the before-image of every entry the run wrote and nobody edited since",
  tags,
  request: { params: runParams },
  responses: {
    202: ok(state, "Started in the background"),
    400: { description: "`INVALID_CHOICE`", content: errorContent },
    404: { description: "`RUN_NOT_FOUND`", content: errorContent },
    409: { description: "`RUN_NOT_UNDOABLE`", content: errorContent },
  },
});
