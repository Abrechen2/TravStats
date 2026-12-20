import { flightSpan } from "./flightSpan";
import type { DbTransaction } from "../../db";
import { markTravTrackDaysDirty, zoneEvidenceDays } from "../travtrack/dirtyDays";
import { writerOf } from "./collect";
import { invertsSpan } from "./domains/judge";
import { hashColumns } from "./resolve";
import type { Columns, ZoneCompletionDomain } from "./types";

/**
 * One row of an apply or an undo, inside its own transaction. The row is locked first, so an
 * edit cannot slip in between the hash check and the write; the hash then proves the row is the
 * one the account reviewed (apply) or the one the apply left behind (undo). Anything else is
 * skipped and counted, never overwritten.
 */

/** Table of each domain — constants, never input; used only to take the row lock. */
const TABLE: Record<ZoneCompletionDomain, string> = {
  flights: "flights",
  lodging_stays: "lodging_stays",
  place_visits: "place_visits",
  cruise_stops: "cruise_stops",
  cruises: "cruises",
  trip_stops: "trip_stops",
};

export interface StepRow {
  domain: string;
  rowId: string;
  part: string;
  rowHash: string;
  afterHash: string | null;
  zone: string | null;
  before: unknown;
  proposal: unknown;
  days: string[];
}

// A preview persisted before the duration check can still carry an unsafe answer.
const spanKeys: Partial<Record<ZoneCompletionDomain, [string, string]>> = {
  lodging_stays: ["checkInAt", "checkOutAt"],
  cruise_stops: ["arrivalUtc", "departureUtc"],
  trip_stops: ["startUtc", "endUtc"],
};

function unsafeSpan(part: StepRow, now: Columns): boolean {
  if (part.domain === "flights" && part.part === "semantics")
    return flightSpan(now, part.proposal as Columns).invalid;
  const keys = spanKeys[part.domain as ZoneCompletionDomain];
  if (!keys) return false;
  const values = part.proposal as Columns;
  const start = values[keys[0]];
  const end = values[keys[1]];
  return (
    typeof start === "string" &&
    typeof end === "string" &&
    invertsSpan(new Date(start), new Date(end))
  );
}

export type StepResult =
  { ok: true; afterHash: string | null } | { ok: false; reason: "changed" | "gone" };

async function lockRow(
  tx: DbTransaction,
  domain: string
): Promise<(rowId: string) => Promise<void>> {
  const table = TABLE[domain as ZoneCompletionDomain];
  if (!table) throw new Error(`zone completion: unknown domain ${domain}`);
  return async (rowId: string) => {
    await tx.$queryRawUnsafe(`SELECT 1 FROM "${table}" WHERE id = $1 FOR UPDATE`, rowId);
  };
}

/** The days a written or restored zone moves the travel-local windows of: D-1 .. D+8. */
async function markDays(tx: DbTransaction, userId: string, days: string[]): Promise<void> {
  await markTravTrackDaysDirty(tx, userId, zoneEvidenceDays(days));
}

/**
 * All parts of one entry (a flight's two ends, a cruise's two ends) move together: they were
 * hashed from the same row, and writing one end would change the witness of the other.
 */
export async function applyStep(
  tx: DbTransaction,
  userId: string,
  parts: readonly StepRow[]
): Promise<StepResult> {
  const { domain, rowId } = parts[0];
  const writer = writerOf(domain);
  await (
    await lockRow(tx, domain)
  )(rowId);
  const now = await writer.snapshot(tx, rowId, parts[0].part);
  if (!now) return { ok: false, reason: "gone" };
  if (parts.some((p) => hashColumns(now) !== p.rowHash || unsafeSpan(p, now)))
    return { ok: false, reason: "changed" };
  for (const p of parts) {
    const count = await writer.apply(tx, rowId, p.part, p.proposal as Columns);
    // Throwing rolls the other parts back: an entry is written whole or not at all.
    if (count !== 1) throw new PartChangedError();
  }
  const after = await writer.snapshot(tx, rowId, parts[0].part);
  await markDays(
    tx,
    userId,
    parts.flatMap((p) => p.days)
  );
  return { ok: true, afterHash: after ? hashColumns(after) : null };
}

export async function undoStep(
  tx: DbTransaction,
  userId: string,
  parts: readonly StepRow[]
): Promise<StepResult> {
  const { domain, rowId } = parts[0];
  const writer = writerOf(domain);
  await (
    await lockRow(tx, domain)
  )(rowId);
  const now = await writer.snapshot(tx, rowId, parts[0].part);
  if (!now) return { ok: false, reason: "gone" };
  if (parts.some((p) => !p.afterHash || !p.zone || hashColumns(now) !== p.afterHash)) {
    return { ok: false, reason: "changed" };
  }
  for (const p of parts) {
    const count = await writer.restore(tx, rowId, p.part, p.before as Columns, p.zone as string);
    if (count !== 1) throw new PartChangedError();
  }
  await markDays(
    tx,
    userId,
    parts.flatMap((p) => p.days)
  );
  return { ok: true, afterHash: null };
}

/** A part whose zone column moved under the lock: the whole entry's transaction rolls back. */
export class PartChangedError extends Error {
  constructor() {
    super("zone completion: a part of the entry changed under the lock");
    this.name = "PartChangedError";
  }
}
