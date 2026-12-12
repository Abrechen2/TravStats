import { prisma } from "../../db";
import type { RunCounts } from "./dryRun";

/**
 * The zone completion as a background task (spec 2026-12-11, "Hintergrundaufgaben"): one entry
 * in the generic task list, read from the account's latest run.
 */

export type ZoneCompletionStatus =
  "idle" | "pending" | "running" | "done" | "failed" | "needsConfirmation";

export interface ZoneCompletionSummary {
  runId: string;
  runStatus: string;
  writes: number;
  reports: number;
  asks: number;
  applied: number;
  skipped: number;
}

export interface ZoneCompletionState {
  id: "zoneCompletion";
  kind: "recurring";
  status: ZoneCompletionStatus;
  progress: { done: number; total: number } | null;
  startedAt: string | null;
  finishedAt: string | null;
  etaSeconds: number | null;
  summary: ZoneCompletionSummary | null;
  actionPath: string;
}

export const ZONE_COMPLETION_ACTION_PATH = "/pending-updates#zone-completion";

const STATUS_OF: Record<string, ZoneCompletionStatus> = {
  empty: "done",
  confirmed: "pending",
  applying: "running",
  undoing: "running",
  applied: "done",
  undone: "done",
  failed: "failed",
  undo_failed: "failed",
};

function totals(counts: unknown): { writes: number; reports: number; asks: number } {
  const domains = (counts as RunCounts | null)?.domains ?? {};
  const out = { writes: 0, reports: 0, asks: 0 };
  for (const d of Object.values(domains)) {
    out.writes += d.write;
    out.reports += d.report;
    out.asks += d.ask;
  }
  return out;
}

export async function zoneCompletionState(userId: string): Promise<ZoneCompletionState> {
  const run = await prisma.zoneCompletionRun.findFirst({
    where: { userId, status: { not: "superseded" } },
    orderBy: { createdAt: "desc" },
  });
  const base: ZoneCompletionState = {
    id: "zoneCompletion",
    kind: "recurring",
    status: "idle",
    progress: null,
    startedAt: null,
    finishedAt: null,
    etaSeconds: null,
    summary: null,
    actionPath: ZONE_COMPLETION_ACTION_PATH,
  };
  if (!run) return base;
  const t = totals(run.counts);
  const status =
    run.status === "dry_run"
      ? t.writes > 0
        ? "needsConfirmation"
        : "done"
      : (STATUS_OF[run.status] ?? "idle");
  const progress =
    status === "running" || status === "pending" || run.status === "applied"
      ? { done: run.done, total: run.total }
      : null;
  let etaSeconds: number | null = null;
  if (status === "running" && run.startedAt && run.done > 0 && run.total > run.done) {
    const perRow = (Date.now() - run.startedAt.getTime()) / 1000 / run.done;
    etaSeconds = Math.round(perRow * (run.total - run.done));
  }
  return {
    ...base,
    status,
    progress,
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: (run.undoneAt ?? run.finishedAt)?.toISOString() ?? null,
    etaSeconds,
    summary: {
      runId: run.id,
      runStatus: run.status,
      ...t,
      applied: run.applied,
      skipped: run.skipped,
    },
  };
}
