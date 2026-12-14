import type { DbTransaction } from "../../db";
import type { Prisma } from "../../prisma";
import type { ChoiceOption } from "./types";

/**
 * The account's picks for the entries the job does not decide (owner, 2026-12-12). A pick names
 * one answer the card offered for one entry; it turns that entry into the write the answer
 * carries, inside the same transaction that confirms the run. Previously kept
 * entries require an explicit choice even when accepting defaults in bulk.
 */

/** Row id (of the run's row) → the key of the picked answer. */
export type Choices = Record<string, string>;

/** The facts a listed (`report`) entry carries for the card, read back from its proposal. */
export function reportEvidenceOf(
  action: string,
  proposal: unknown
): Record<string, unknown> | null {
  if (action !== "report" || !proposal || typeof proposal !== "object") return null;
  const e = (proposal as { evidence?: unknown }).evidence;
  return e && typeof e === "object" ? (e as Record<string, unknown>) : null;
}

export interface AskPayload {
  options: ChoiceOption[];
  evidence: Record<string, unknown> | null;
}

/** The answers an `ask` row offers, read back from its stored proposal; null when it offers none. */
export function askOf(action: string, proposal: unknown): AskPayload | null {
  if (action !== "ask" || !proposal || typeof proposal !== "object") return null;
  const p = proposal as Partial<AskPayload>;
  if (!Array.isArray(p.options) || p.options.length === 0) return null;
  return { options: p.options, evidence: p.evidence ?? null };
}

/** The account's explicit "leave this entry as it is". */
export const KEEP = "keep";
/**
 * The row status of an entry the account left as it is — by `keep`, or by confirming the card
 * without answering it. It is stored so a retry of the same run, and the recurring check, never
 * decide it later (forgejo#446 findings 1 and 2).
 */
export const KEPT = "kept";

/**
 * The picks a confirmation applies: the account's own, plus the default answer of every offered
 * entry it did not answer (owner, 2026-12-13: nobody reads 155 rows). `keep` leaves an entry
 * untouched. The defaults are part of the stored proposal the token covers, so the card that was
 * confirmed is the card that showed them.
 */
export function withDefaults(
  rows: ReadonlyArray<{ id: string; action: string; proposal: unknown; status?: string }>,
  choices: Choices,
  /** Only these rows take their default (the ones the card showed); null = every row. */
  shown: ReadonlySet<string> | null = null
): Choices {
  const out: Choices = {};
  for (const [id, key] of Object.entries(choices)) if (key !== KEEP) out[id] = key;
  for (const r of rows) {
    if (r.id in choices) continue;
    // An entry the account already left as it is (an earlier confirmation of this run) stays.
    if (r.status === KEPT) continue;
    if (shown && !shown.has(r.id)) continue;
    const key = askOf(r.action, r.proposal)?.evidence?.defaultKey;
    if (typeof key === "string") out[r.id] = key;
  }
  return out;
}

export interface Pick {
  id: string;
  option: ChoiceOption;
}

/** Each pick must name an `ask` row of this run and one of its offered answers; else null. */
export function resolvePicks(
  rows: ReadonlyArray<{ id: string; action: string; proposal: unknown }>,
  choices: Choices,
  byDefault: ReadonlySet<string> = new Set()
): Pick[] | null {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const picks: Pick[] = [];
  for (const [id, key] of Object.entries(choices)) {
    const row = byId.get(id);
    const ask = row ? askOf(row.action, row.proposal) : null;
    const option = ask?.options.find((o) => o.key === key);
    if (!option) return null;
    // A default the account never saw confirmed marks the entry unconfirmed.
    const unproven = byDefault.has(id) && ask?.evidence?.unconfirmedByDefault === true;
    picks.push({
      id,
      option: unproven
        ? { ...option, values: { ...option.values, timeUnconfirmed: true } }
        : option,
    });
  }
  return picks;
}

const json = (v: unknown) => v as unknown as Prisma.InputJsonValue;

/**
 * Turns each picked entry into the write its answer carries. `zoneSource: chosen` records that
 * the account, not the job, decided; the undo restores the before-image the dry run kept.
 */
export async function writePicks(tx: DbTransaction, runId: string, picks: Pick[]): Promise<void> {
  for (const { id, option } of picks) {
    const r = await tx.zoneCompletionRow.updateMany({
      where: { id, runId, action: "ask", status: { in: ["proposed", KEPT] } },
      data: {
        action: "write",
        status: "proposed",
        zone: option.zone,
        zoneSource: "chosen",
        proposal: json(option.values),
        sample: option.sample ? json(option.sample) : undefined,
      },
    });
    if (r.count !== 1) throw new Error("zone completion: a picked entry is no longer open");
  }
}

/** Marks the entries a confirmation leaves as they are, so no later turn decides them. */
export async function markKept(
  tx: DbTransaction,
  runId: string,
  /** The rows the account saw; null = every offered row (an explicit bulk confirmation). */
  shown: ReadonlySet<string> | null
): Promise<void> {
  await tx.zoneCompletionRow.updateMany({
    where: {
      runId,
      action: "ask",
      status: "proposed",
      ...(shown ? { id: { in: [...shown] } } : {}),
    },
    data: { status: KEPT },
  });
}
