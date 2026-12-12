import { prisma } from "../../db";
import { findLatestJob } from "../jobs/jobRegistry";
import { zoneCompletionState } from "../zoneCompletion/state";
import {
  etaFromRate,
  registerBackgroundTask,
  taskState,
  type BackgroundTaskState,
} from "./registry";

/** The providers this server ships. Imported once by the route; a later one registers itself. */

/** Where a person finds the maintenance tools the zone job lives in. */
const WARTUNG_PATH = "/settings/wartung#timeModel";

registerBackgroundTask({
  id: "travelDayRecut",
  async read({ userId, now }): Promise<BackgroundTaskState> {
    const base = {
      id: "travelDayRecut",
      kind: "oneShot" as const,
      titleKey: "tasks.travelDayRecut.title",
      actionPath: "/settings/tt-daten",
    };
    const row = await prisma.travelDayRecut.findUnique({ where: { userId } });
    if (!row) return taskState(base);
    const started = row.startedAt?.toISOString() ?? null;
    const finished = row.finishedAt?.toISOString() ?? null;
    if (row.status === "done") {
      return taskState({
        ...base,
        status: "done",
        startedAt: started,
        finishedAt: finished,
        ...(row.daysChanged !== null ? { summary: { daysChanged: row.daysChanged } } : {}),
      });
    }
    if (row.status === "marked") {
      const total = row.daysTotal;
      const done = Math.min(row.daysDone ?? 0, total ?? 0);
      return taskState({
        ...base,
        status: "running",
        startedAt: started,
        progress: total !== null && total > 0 ? { done, total } : null,
        etaSeconds: total ? etaFromRate(row.startedAt, done, total, now) : null,
      });
    }
    return taskState({ ...base, status: "pending" });
  },
});

registerBackgroundTask({
  id: "zoneReResolve",
  adminOnly: true,
  async read(): Promise<BackgroundTaskState> {
    const base = {
      id: "zoneReResolve",
      kind: "oneShot" as const,
      titleKey: "tasks.zoneReResolve.title",
      actionPath: WARTUNG_PATH,
    };
    const job = findLatestJob(["timeZones.reResolveDryRun", "timeZones.reResolveApply"]);
    if (!job) return taskState(base);
    const status =
      job.status === "running" ? "running" : job.status === "failed" ? "failed" : "done";
    return taskState({
      ...base,
      status,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      progress: job.progress && job.progress.total > 0 ? { ...job.progress } : null,
      etaSeconds:
        job.status === "running" && job.progress
          ? etaFromRate(new Date(job.startedAt), job.progress.done, job.progress.total, new Date())
          : null,
      summary: { step: job.kind === "timeZones.reResolveApply" ? "apply" : "check" },
    });
  },
});

/** The zone completion of stored entries: read from the account's latest run. */
registerBackgroundTask({
  id: "zoneCompletion",
  async read({ userId }): Promise<BackgroundTaskState> {
    const state = await zoneCompletionState(userId);
    return taskState({
      id: "zoneCompletion",
      kind: state.kind,
      titleKey: "tasks.zoneCompletion.title",
      actionPath: state.actionPath,
      status: state.status,
      progress: state.progress,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
      etaSeconds: state.etaSeconds,
      ...(state.summary ? { summary: { ...state.summary } } : {}),
    });
  },
});
