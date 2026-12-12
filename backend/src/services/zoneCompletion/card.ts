import { prisma } from "../../db";
import logger from "../../utils/logger";
import { runHeavyJob } from "../jobs/heavySlot";
import { applyRun, undoRun } from "./apply";
import { confirmTokenOf, lockAccount, type RunCounts } from "./dryRun";

/**
 * The ONE inbox card of the zone completion: what the dry run found, the exceptions in their
 * own sections, a before/after sample, and the confirmation — bound to the run AND to the token
 * of exactly the rows shown, so nothing is written that the account did not see.
 */

/** How long an applied run keeps its card (and its undo button) in the inbox. */
const APPLIED_CARD_DAYS = 14;
const SAMPLE_ROWS = 5;
const SECTION_ROWS = 25;
const VISIBLE = ["dry_run", "confirmed", "applying", "undoing", "failed", "undo_failed", "applied"];

export interface CardRow {
  domain: string;
  part: string;
  classification: string;
  zone: string | null;
  candidates: string[];
  sample: { before: string | null; after: string | null } | null;
  link: string | null;
}

export interface ZoneCompletionCard {
  run: {
    id: string;
    status: string;
    createdAt: string;
    tzdata: string | null;
    resolver: string;
    total: number;
    done: number;
    applied: number;
    skipped: number;
    error: string | null;
  };
  counts: RunCounts;
  confirmToken: string | null;
  samples: CardRow[];
  sections: Record<string, { count: number; rows: CardRow[] }>;
}

const toCardRow = (r: {
  domain: string;
  part: string;
  classification: string;
  zone: string | null;
  candidates: string[];
  sample: unknown;
  link: string | null;
}): CardRow => ({
  domain: r.domain,
  part: r.part,
  classification: r.classification,
  zone: r.zone,
  candidates: r.candidates,
  sample: (r.sample as CardRow["sample"]) ?? null,
  link: r.link,
});

export async function zoneCompletionCard(userId: string): Promise<ZoneCompletionCard | null> {
  const run = await prisma.zoneCompletionRun.findFirst({
    where: { userId, status: { in: VISIBLE } },
    orderBy: { createdAt: "desc" },
  });
  if (!run) return null;
  if (run.status === "applied") {
    const age = Date.now() - (run.finishedAt ?? run.createdAt).getTime();
    if (age > APPLIED_CARD_DAYS * 86_400_000) return null;
  }
  const rows = await prisma.zoneCompletionRow.findMany({
    where: { runId: run.id },
    orderBy: [{ domain: "asc" }, { rowId: "asc" }, { part: "asc" }],
  });
  const sections: ZoneCompletionCard["sections"] = {};
  for (const r of rows) {
    const key = r.exception ?? (r.action === "write" ? null : r.classification);
    if (!key) continue;
    const s = (sections[key] ??= { count: 0, rows: [] });
    s.count += 1;
    if (s.rows.length < SECTION_ROWS) s.rows.push(toCardRow(r));
  }
  return {
    run: {
      id: run.id,
      status: run.status,
      createdAt: run.createdAt.toISOString(),
      tzdata: run.tzdata,
      resolver: run.resolver,
      total: run.total,
      done: run.done,
      applied: run.applied,
      skipped: run.skipped,
      error: run.error,
    },
    counts: run.counts as unknown as RunCounts,
    confirmToken: run.status === "dry_run" || run.status === "failed" ? confirmTokenOf(rows) : null,
    samples: rows
      .filter((r) => r.action === "write")
      .slice(0, SAMPLE_ROWS)
      .map(toCardRow),
    sections,
  };
}

/** Runs the work in the heavy slot without holding the request; a failure is logged, and the
 * run's own status (failed / still confirmed) is what the card shows. */
function startInSlot(name: string, runId: string, work: () => Promise<boolean>): void {
  runHeavyJob(name, work).catch((error: unknown) => {
    logger.warn({ operation: `${name}.startFailed`, runId, error });
  });
}

export type ConfirmOutcome =
  "started" | "notFound" | "notOpen" | "tokenMismatch" | "nothingToWrite";

/** Confirms the run the card showed and starts the apply in the heavy slot. */
export async function confirmZoneCompletion(
  userId: string,
  runId: string,
  token: string
): Promise<ConfirmOutcome> {
  const run = await prisma.zoneCompletionRun.findFirst({ where: { id: runId, userId } });
  if (!run) return "notFound";
  if (run.status !== "dry_run" && run.status !== "failed") return "notOpen";
  const rows = await prisma.zoneCompletionRow.findMany({
    where: { runId },
    select: { id: true, rowHash: true, proposal: true, action: true },
  });
  if (confirmTokenOf(rows) !== token) return "tokenMismatch";
  if (!rows.some((r) => r.action === "write")) return "nothingToWrite";
  const claimed = await prisma.$transaction(async (tx) => {
    await lockAccount(tx, userId);
    return tx.zoneCompletionRun.updateMany({
      where: { id: runId, status: run.status },
      data: { status: "confirmed", confirmedAt: new Date() },
    });
  });
  if (claimed.count !== 1) return "notOpen";
  // Overlap leaves the run `confirmed`: the scheduler resumes it in its next turn.
  startInSlot("zoneCompletionApply", runId, () => applyRun(runId));
  return "started";
}

export type UndoOutcome = "started" | "notFound" | "notUndoable";

export async function undoZoneCompletion(userId: string, runId: string): Promise<UndoOutcome> {
  const run = await prisma.zoneCompletionRun.findFirst({ where: { id: runId, userId } });
  if (!run) return "notFound";
  if (!["applied", "failed", "undo_failed"].includes(run.status)) return "notUndoable";
  const claimed = await prisma.zoneCompletionRun.updateMany({
    where: { id: runId, status: run.status },
    data: { status: "undoing" },
  });
  if (claimed.count !== 1) return "notUndoable";
  // Overlap leaves the run `undoing`: the scheduler resumes it in its next turn.
  startInSlot("zoneCompletionUndo", runId, () => undoRun(runId));
  return "started";
}
