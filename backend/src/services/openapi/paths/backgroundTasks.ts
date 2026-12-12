/**
 * Hintergrundaufgaben (2026-12-11): the one-off and recurring background jobs of the calling
 * account, from stored state only. Enveloped family.
 */
import { z } from "zod";
import { registry } from "../registry";

export const backgroundTaskSchema = z.object({
  id: z.string().describe("Stable task id, e.g. `travelDayRecut`"),
  kind: z.enum(["oneShot", "recurring"]),
  titleKey: z.string().describe("Web copy key (`backgroundTasks:<titleKey>`)"),
  status: z.enum(["idle", "pending", "running", "done", "failed", "needsConfirmation"]),
  progress: z
    .object({ done: z.number().int(), total: z.number().int() })
    .nullable()
    .describe("Null while the task does not count its work"),
  startedAt: z.string().datetime().nullable(),
  finishedAt: z.string().datetime().nullable(),
  etaSeconds: z.number().int().nullable().describe("From the observed rate; null while unknown"),
  summary: z
    .record(z.string(), z.union([z.string(), z.number()]))
    .nullable()
    .describe("Counts and facts the web words itself, e.g. `daysChanged`"),
  actionPath: z.string().nullable().describe("The settings address of the task's detail"),
});

export const backgroundTasksSchema = z.object({
  success: z.literal(true),
  data: z.object({ tasks: z.array(backgroundTaskSchema) }),
});

registry.registerPath({
  method: "get",
  path: "/background-tasks",
  summary: "Background tasks of the account: status, progress, remaining time",
  description:
    "Every registered one-off or recurring background task as seen by the caller (admin-only " +
    "tasks only for admins). Read from stored state; never starts or advances a task. A task " +
    "whose reader failed is listed as `failed`, never left out.",
  tags: ["Settings"],
  responses: {
    200: {
      description: "The tasks",
      content: { "application/json": { schema: backgroundTasksSchema } },
    },
  },
});
