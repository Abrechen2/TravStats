import { flightEvidence, flightPreview, flightSpan } from "./flightSpan";
import type { Columns } from "./types";
import { prisma } from "../../db";
import logger from "../../utils/logger";
import { runHeavyJob } from "../jobs/heavySlot";
import { applyRun, undoRun } from "./apply";
import {
  askOf,
  KEEP,
  markKept,
  reportEvidenceOf,
  resolvePicks,
  withDefaults,
  writePicks,
  type Choices,
} from "./choices";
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
/**
 * Entries offered for a pick are shown one by one; the card holds this many per section (the
 * route accepts as many picks). Beyond it the card says "N of M" instead of hiding the rest.
 */
export const CHOICE_ROWS = 500;
const VISIBLE = ["dry_run", "confirmed", "applying", "undoing", "failed", "undo_failed", "applied"];

export interface CardOption {
  flight?: ReturnType<typeof flightPreview>;
  key: string;
  zone: string;
  gap: "earlier" | "later" | null;
  reading: "wall" | "utc" | null;
  /** A wall reading in the repeated autumn hour: which occurrence it writes; else null. */
  fold: "earlier" | "later" | null;
  sample: { before: string | null; after: string | null } | null;
}

export interface CardRow {
  /** The run's row: what a pick names. */
  id: string;
  rowId: string;
  status: string;
  /** `chosen` once the account picked the answer this row was written with. */
  zoneSource: string | null;
  /** The answers the account may pick; empty when the entry is only listed. */
  options: CardOption[];
  evidence: Record<string, unknown> | null;
  domain: string;
  part: string;
  classification: string;
  zone: string | null;
  candidates: string[];
  sample: { before: string | null; after: string | null } | null;
  link: string | null;
}

export interface ZoneCompletionCard {
  /**
   * Entries offered a default answer that this card does not list (a section holds
   * `CHOICE_ROWS` at most). A confirmation leaves them alone unless it names them (`includeUnseen`).
   */
  unseenChoices: number;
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

// Keep the signed, stored proposal intact. Present and confirm the same safe
// subset even when the preview predates the duration check.
function safeRow<
  T extends { action: string; proposal: unknown; before: unknown; domain: string; part: string },
>(r: T): T {
  if (r.domain !== "flights" || r.part !== "semantics") return r;
  const ask = askOf(r.action, r.proposal);
  if (!ask) return r;
  const options = ask.options.filter((o) => !flightSpan(r.before as Columns, o.values).invalid);
  if (options.length === ask.options.length) return r;
  const evidence = { ...ask.evidence };
  if (!options.some((o) => o.key === evidence.defaultKey)) delete evidence.defaultKey;
  if (!options.length)
    return { ...r, action: "report", exception: "classification_conflict", proposal: { evidence } };
  return { ...r, proposal: { options, evidence } };
}

const toCardRow = (r: {
  before: unknown;
  id: string;
  rowId: string;
  status: string;
  action: string;
  zoneSource: string | null;
  proposal: unknown;
  domain: string;
  part: string;
  classification: string;
  zone: string | null;
  candidates: string[];
  sample: unknown;
  link: string | null;
}): CardRow => {
  const ask = askOf(r.action, r.proposal);
  return {
    id: r.id,
    rowId: r.rowId,
    status: r.status,
    zoneSource: r.zoneSource,
    options: (ask?.options ?? []).map((o) => ({
      key: o.key,
      zone: o.zone,
      gap: o.gap,
      reading: o.reading ?? null,
      ...(o.reading && {
        flight: flightPreview(r.before as Columns, o.values, ask?.evidence?.zones),
      }),
      fold: o.fold ?? null,
      sample: o.sample,
    })),
    evidence:
      r.domain === "flights" && ask
        ? flightEvidence(r.before as Columns, ask.evidence)
        : (ask?.evidence ?? reportEvidenceOf(r.action, r.proposal)),
    domain: r.domain,
    part: r.part,
    classification: r.classification,
    zone: r.zone,
    candidates: r.candidates,
    sample: (r.sample as CardRow["sample"]) ?? null,
    link: r.link,
  };
};

interface SectionedRow {
  id: string;
  exception: string | null;
  action: string;
  zoneSource: string | null;
  classification: string;
  proposal: unknown;
}

/** The card section a row is listed in; null when it only counts as a plain write. */
const sectionKeyOf = (r: SectionedRow): string | null =>
  r.exception ?? (r.action === "write" && r.zoneSource !== "chosen" ? null : r.classification);

/** The rows (in card order) each section lists: `CHOICE_ROWS` offered entries, else `SECTION_ROWS`. */
function listedRows<T extends SectionedRow>(rows: readonly T[]): Map<string, T[]> {
  const sections = new Map<string, T[]>();
  for (const r of rows) {
    const key = sectionKeyOf(r);
    if (!key) continue;
    const list = sections.get(key) ?? [];
    sections.set(key, list);
    if (list.length < (askOf(r.action, r.proposal) ? CHOICE_ROWS : SECTION_ROWS)) list.push(r);
  }
  return sections;
}

/** Ids of the offered entries the card lists; the rest were never in front of the account. */
function shownChoiceIds(rows: readonly SectionedRow[]): Set<string> {
  const shown = new Set<string>();
  for (const list of listedRows(rows).values())
    for (const r of list) if (askOf(r.action, r.proposal)) shown.add(r.id);
  return shown;
}

const unseenOf = (rows: readonly (SectionedRow & { status: string })[]): number => {
  const shown = shownChoiceIds(rows);
  return rows.filter(
    (r) =>
      r.status === "proposed" &&
      !shown.has(r.id) &&
      typeof askOf(r.action, r.proposal)?.evidence?.defaultKey === "string"
  ).length;
};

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
  const storedRows = await prisma.zoneCompletionRow.findMany({
    where: { runId: run.id },
    orderBy: [{ status: "desc" }, { domain: "asc" }, { rowId: "asc" }, { part: "asc" }],
  });
  const rows = storedRows.map(safeRow);
  const sections: ZoneCompletionCard["sections"] = {};
  for (const r of rows) {
    const key = sectionKeyOf(r);
    if (key) (sections[key] ??= { count: 0, rows: [] }).count += 1;
  }
  for (const [key, list] of listedRows(rows)) sections[key].rows = list.map(toCardRow);
  return {
    unseenChoices: unseenOf(rows),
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
    confirmToken:
      run.status === "dry_run" || run.status === "failed" ? confirmTokenOf(storedRows) : null,
    samples: rows
      .filter((r) => r.action === "write" && r.zoneSource !== "chosen")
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
  "started" | "notFound" | "notOpen" | "tokenMismatch" | "invalidChoice" | "nothingToWrite";

/**
 * Confirms the run the card showed and starts the apply in the heavy slot. `choices` are the
 * account's picks for entries offered one by one; only those entries are written, the rest of
 * them stay untouched.
 */
export async function confirmZoneCompletion(
  userId: string,
  runId: string,
  token: string,
  choices: Choices = {},
  opts: { includeUnseen?: boolean } = {}
): Promise<ConfirmOutcome> {
  const run = await prisma.zoneCompletionRun.findFirst({ where: { id: runId, userId } });
  if (!run) return "notFound";
  if (run.status !== "dry_run" && run.status !== "failed") return "notOpen";
  const storedRows = await prisma.zoneCompletionRow.findMany({
    where: { runId },
    select: {
      id: true,
      rowHash: true,
      proposal: true,
      before: true,
      domain: true,
      part: true,
      action: true,
      status: true,
      exception: true,
      zoneSource: true,
      classification: true,
    },
    orderBy: [{ status: "desc" }, { domain: "asc" }, { rowId: "asc" }, { part: "asc" }],
  });
  if (confirmTokenOf(storedRows) !== token) return "tokenMismatch";
  const rows = storedRows.map(safeRow);
  // Defaults reach only the entries the card listed, unless the account named the rest too.
  const shown = opts.includeUnseen ? null : shownChoiceIds(rows);
  const filled = withDefaults(rows, choices, shown);
  const picks = resolvePicks(
    rows,
    filled,
    new Set(Object.keys(filled).filter((id) => !(id in choices)))
  );
  if (!picks) return "invalidChoice";
  const writes = rows.filter((r) => r.action === "write").length + picks.length;
  // A review can consist entirely of explicit exclusions. Persist them and
  // let the normal worker finish the empty write queue.
  const kept = rows.some(
    (r) => choices[r.id] === KEEP && (!shown || shown.has(r.id)) && askOf(r.action, r.proposal)
  );
  if (writes === 0 && !kept) return "nothingToWrite";
  const claimed = await prisma.$transaction(async (tx) => {
    await lockAccount(tx, userId);
    const c = await tx.zoneCompletionRun.updateMany({
      where: { id: runId, status: run.status },
      data: { status: "confirmed", confirmedAt: new Date(), total: writes },
    });
    if (c.count === 1) {
      await writePicks(tx, runId, picks);
      // What the account saw and did not answer, or answered "keep", stays as it is — also for
      // the retry of a run that failed half-way (forgejo#446, finding 2).
      await markKept(tx, runId, shown);
    }
    return c;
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
