import { createHash } from "crypto";

import { prisma, type DbTransaction } from "../../db";
import type { Prisma } from "../../prisma";
import { KEPT } from "./choices";
import { collectCandidates, resolverVersion, tzdataVersion } from "./collect";
import { hashColumns } from "./resolve";
import type { Candidate, ZoneCompletionAction } from "./types";

/**
 * The dry run: every entry of one account judged, nothing written. The run stores each row's
 * before-image, proposal and hash, so the apply can later write exactly what the card showed —
 * and only while the row is still the one that was reviewed.
 *
 * One open card per account: a new dry run supersedes an earlier unconfirmed one. While a run
 * is being applied or undone no new dry run starts (the apply would race it).
 */

export const OPEN_STATUSES = ["dry_run"] as const;
export const BUSY_STATUSES = ["confirmed", "applying", "undoing"] as const;
/** A run that stopped half-way: its card (retry, undo) must stay in front of the account. */
export const UNFINISHED_STATUSES = ["failed", "undo_failed"] as const;

export type DomainCounts = Record<ZoneCompletionAction, number>;
export interface RunCounts {
  domains: Record<string, DomainCounts>;
  exceptions: Record<string, number>;
}

export function countsOf(
  candidates: readonly Candidate[],
  kept: ReadonlySet<Candidate> = new Set()
): RunCounts {
  const domains: Record<string, DomainCounts> = {};
  const exceptions: Record<string, number> = {};
  for (const c of candidates) {
    const d = (domains[c.domain] ??= { write: 0, report: 0, ask: 0 });
    // An entry with a default answer is written on confirmation unless the account says "keep".
    d[c.action === "ask" && c.evidence?.defaultKey && !kept.has(c) ? "write" : c.action] += 1;
    if (c.exception) exceptions[c.exception] = (exceptions[c.exception] ?? 0) + 1;
  }
  return { domains, exceptions };
}

const json = (v: unknown) => v as unknown as Prisma.InputJsonValue;

/** A write's values, or an `ask` entry's answers (and evidence) the card offers for a pick. */
function proposalOf(c: Candidate): Prisma.InputJsonValue | undefined {
  if (c.proposal) return json(c.proposal);
  if (c.action === "ask" && c.options && c.options.length > 0) {
    return json({ options: c.options, evidence: c.evidence ?? null });
  }
  // A listed entry keeps what the card needs to explain it (a flight's route, its documents).
  if (c.action === "report" && c.evidence) return json({ evidence: c.evidence });
  return undefined;
}

/**
 * The token a confirmation must echo: it covers exactly the rows the apply would write and what
 * it would write into them — and every entry offered for a pick with the answers it offered —
 * so a confirmation given for one card cannot apply another, nor pick an answer it never showed.
 */
export function confirmTokenOf(
  rows: ReadonlyArray<{ id: string; rowHash: string; proposal: unknown; action: string }>
): string {
  const writes = rows
    .filter((r) => r.action === "write" || (r.action === "ask" && r.proposal != null))
    .map((r) => [r.id, r.rowHash, JSON.stringify(r.proposal)])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return createHash("sha256").update(JSON.stringify(writes)).digest("hex");
}

/**
 * One account's dry runs and confirmations take turns: without it two requests could each
 * supersede nothing and leave two open, confirmable cards (Codex review, 2026-12-12).
 */
export async function lockAccount(tx: DbTransaction, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtext('zone_completion'), hashtext(${userId}))) AS l`;
}

export type DryRunOutcome =
  | { kind: "created"; runId: string; writes: number }
  | { kind: "busy"; runId: string }
  | { kind: "unfinished"; runId: string }
  | { kind: "nothingNew" };

/**
 * Entries an earlier card left as they are, as `domain|rowId|part|rowHash` — the hash ends the
 * silence the moment the entry itself changes.
 */
async function leftAsTheyAre(userId: string): Promise<Set<string>> {
  const kept = await prisma.zoneCompletionRow.findMany({
    where: { status: "kept", run: { userId } },
    select: { domain: true, rowId: true, part: true, rowHash: true },
  });
  return new Set(kept.map((k) => `${k.domain}|${k.rowId}|${k.part}|${k.rowHash}`));
}

/**
 * `stragglersOnly` (the recurring check): a new dry run only when the account has something to
 * decide — a write, or an entry offered with answers — that no earlier card left as it is, and
 * no card is already open. Reported rows alone do not open a card. The check itself only ever
 * prepares the card; nothing is written before the account confirms it.
 */
export async function createDryRun(
  userId: string,
  opts: { stragglersOnly?: boolean } = {}
): Promise<DryRunOutcome> {
  const busy = await prisma.zoneCompletionRun.findFirst({
    where: { userId, status: { in: [...BUSY_STATUSES] } },
    select: { id: true },
  });
  if (busy) return { kind: "busy", runId: busy.id };
  const unfinished = await prisma.zoneCompletionRun.findFirst({
    where: { userId, status: { in: [...UNFINISHED_STATUSES] } },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (unfinished) return { kind: "unfinished", runId: unfinished.id };

  // Keep old decisions editable, without applying defaults to unchanged rows.
  const candidates = await collectCandidates(userId);
  const left = await leftAsTheyAre(userId);
  const kept = new Set(
    candidates.filter(
      (c) =>
        c.action === "ask" &&
        left.has(`${c.domain}|${c.rowId}|${c.part}|${hashColumns(c.snapshot)}`)
    )
  );
  const counts = countsOf(candidates, kept);
  const writes = candidates.filter((c) => c.action === "write").length;
  if (opts.stragglersOnly) {
    const open = await prisma.zoneCompletionRun.count({
      where: { userId, status: { in: [...OPEN_STATUSES] } },
    });
    if (open > 0) return { kind: "nothingNew" };
    const decidable = candidates.filter(
      (c) =>
        c.action === "write" || (c.action === "ask" && !kept.has(c) && (c.options?.length ?? 0) > 0)
    );
    if (decidable.length === 0) return { kind: "nothingNew" };
  }
  const runId = await prisma.$transaction(async (tx) => {
    await lockAccount(tx, userId);
    const busyNow = await tx.zoneCompletionRun.count({
      where: { userId, status: { in: [...BUSY_STATUSES] } },
    });
    if (busyNow > 0) return null;
    await tx.zoneCompletionRun.updateMany({
      where: { userId, status: { in: [...OPEN_STATUSES] } },
      data: { status: "superseded" },
    });
    const run = await tx.zoneCompletionRun.create({
      data: {
        userId,
        status: candidates.length === 0 ? "empty" : "dry_run",
        tzdata: tzdataVersion(),
        resolver: resolverVersion(),
        counts: json(counts),
        total: writes,
      },
      select: { id: true },
    });
    if (candidates.length > 0) {
      await tx.zoneCompletionRow.createMany({
        data: candidates.map((c) => ({
          runId: run.id,
          domain: c.domain,
          rowId: c.rowId,
          part: c.part,
          classification: c.classification,
          action: c.action,
          status: kept.has(c) ? KEPT : "proposed",
          exception: c.exception,
          zone: c.zone,
          zoneSource: c.zoneSource,
          candidates: c.candidates,
          rowHash: hashColumns(c.snapshot),
          before: json(c.before),
          proposal: proposalOf(c),
          sample: c.sample ? json(c.sample) : undefined,
          days: c.days,
          link: c.link,
        })),
      });
    }
    return run.id;
  });
  if (runId === null) return createDryRun(userId, opts);
  return { kind: "created", runId, writes };
}
