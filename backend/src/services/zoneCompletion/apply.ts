import { prisma } from "../../db";
import logger from "../../utils/logger";
import { applyStep, PartChangedError, undoStep, type StepResult, type StepRow } from "./rowStep";

/**
 * The apply and the undo of one confirmed run. Entry by entry, each in its own transaction,
 * so a restart (or a crash) resumes where it stopped: an apply picks up the rows still
 * `proposed`, an undo the rows still `applied`. Re-running a finished run touches nothing.
 */

const BATCH = 50;
const ROW_SELECT = {
  id: true,
  domain: true,
  rowId: true,
  part: true,
  rowHash: true,
  afterHash: true,
  zone: true,
  before: true,
  proposal: true,
  days: true,
} as const;

type Mode = "apply" | "undo";
type LoadedRow = StepRow & { id: string };

/** Rows of one entry, grouped so its parts move together. */
function groupByEntry(rows: readonly LoadedRow[]): LoadedRow[][] {
  const groups = new Map<string, LoadedRow[]>();
  for (const r of rows) {
    const key = `${r.domain}:${r.rowId}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()];
}

async function stepOne(mode: Mode, userId: string, parts: LoadedRow[]): Promise<StepResult> {
  try {
    return await prisma.$transaction((tx) =>
      mode === "apply" ? applyStep(tx, userId, parts) : undoStep(tx, userId, parts)
    );
  } catch (error) {
    if (error instanceof PartChangedError) return { ok: false, reason: "changed" };
    throw error;
  }
}

async function recordStep(mode: Mode, runId: string, parts: LoadedRow[], r: StepResult) {
  const ids = parts.map((p) => p.id);
  const now = new Date();
  const data =
    mode === "apply"
      ? r.ok
        ? { status: "applied", afterHash: r.afterHash, appliedAt: now }
        : { status: "skipped_changed" }
      : r.ok
        ? { status: "undone", undoneAt: now }
        : { status: "undo_skipped_edited" };
  await prisma.$transaction([
    prisma.zoneCompletionRow.updateMany({ where: { id: { in: ids } }, data }),
    prisma.zoneCompletionRun.update({
      where: { id: runId },
      data: {
        done: { increment: parts.length },
        ...(r.ok ? { applied: { increment: mode === "apply" ? parts.length : 0 } } : {}),
        ...(r.ok ? {} : { skipped: { increment: parts.length } }),
      },
    }),
  ]);
}

async function work(runId: string, userId: string, mode: Mode): Promise<void> {
  const from = mode === "apply" ? "proposed" : "applied";
  for (;;) {
    const rows = (await prisma.zoneCompletionRow.findMany({
      where: { runId, action: "write", status: from },
      select: ROW_SELECT,
      orderBy: [{ domain: "asc" }, { rowId: "asc" }, { part: "asc" }],
      take: BATCH,
    })) as LoadedRow[];
    if (rows.length === 0) return;
    // A batch can cut one entry's parts apart; its rest comes with the next batch, and the
    // entry's hash still holds for it only if the first half was skipped — so take the rest now.
    const last = rows[rows.length - 1];
    const rest = (await prisma.zoneCompletionRow.findMany({
      where: { runId, action: "write", status: from, domain: last.domain, rowId: last.rowId },
      select: ROW_SELECT,
    })) as LoadedRow[];
    const seen = new Set(rows.map((r) => r.id));
    for (const group of groupByEntry([...rows, ...rest.filter((r) => !seen.has(r.id))])) {
      await recordStep(mode, runId, group, await stepOne(mode, userId, group));
    }
  }
}

async function finish(runId: string, mode: Mode, error: unknown): Promise<void> {
  const now = new Date();
  if (error) {
    logger.warn({ operation: `zoneCompletion.${mode}Failed`, runId, error });
    await prisma.zoneCompletionRun.update({
      where: { id: runId },
      data: { status: "failed", error: error instanceof Error ? error.message : String(error), finishedAt: now },
    });
    return;
  }
  await prisma.zoneCompletionRun.update({
    where: { id: runId },
    data: mode === "apply" ? { status: "applied", finishedAt: now } : { status: "undone", undoneAt: now },
  });
}

/** Applies a confirmed run (or resumes one). Returns false when the run is not applicable. */
export async function applyRun(runId: string): Promise<boolean> {
  const claimed = await prisma.zoneCompletionRun.updateMany({
    where: { id: runId, status: { in: ["confirmed", "applying"] } },
    data: { status: "applying", startedAt: new Date(), error: null },
  });
  if (claimed.count !== 1) return false;
  const run = await prisma.zoneCompletionRun.findUniqueOrThrow({ where: { id: runId } });
  let failure: unknown = null;
  try {
    await work(runId, run.userId, "apply");
  } catch (error) {
    failure = error;
  }
  await finish(runId, "apply", failure);
  return failure === null;
}

/** Restores the before-image of every entry the run wrote and nobody edited since. */
export async function undoRun(runId: string): Promise<boolean> {
  const claimed = await prisma.zoneCompletionRun.updateMany({
    where: { id: runId, status: { in: ["applied", "undoing", "failed"] } },
    data: { status: "undoing", done: 0, skipped: 0, error: null },
  });
  if (claimed.count !== 1) return false;
  const run = await prisma.zoneCompletionRun.findUniqueOrThrow({ where: { id: runId } });
  await prisma.zoneCompletionRun.update({
    where: { id: runId },
    data: { total: await prisma.zoneCompletionRow.count({ where: { runId, status: "applied" } }) },
  });
  let failure: unknown = null;
  try {
    await work(runId, run.userId, "undo");
  } catch (error) {
    failure = error;
  }
  await finish(runId, "undo", failure);
  return failure === null;
}
