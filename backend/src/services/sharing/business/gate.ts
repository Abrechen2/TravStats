import type { DbTransaction } from "../../../db";
import type { Prisma } from "../../../prisma";
import type { ShareEntity, SharedRow } from "../adapters";
import { revivedRecord, toJsonFact, type FactRecord } from "../factValues";

/**
 * Business place visits in a linked trip (owner, 2026-12-04): a visit whose purpose is `business`
 * names customers in its place and notes, so it never reaches the other members silently. Per
 * share group (the author's own trip of it) the author chooses:
 *
 * - `share` — it travels like any other visit;
 * - `never` — it stays on this account, and a shared visit that turns business stops syncing;
 * - `ask` (the default, and what every existing trip reads) — it is held in `share_business_holds`
 *   until the author answers "Freigeben" (it is shared, exactly that entry) or "Privat lassen"
 *   (a `private` record, never asked again).
 *
 * The gate is on the AUTHOR's side, before a key or a copy exists: a held visit has no share key,
 * so no copy, notice, pending item or federation message names it anywhere. Its documents are
 * held with it (`adapters/document.ts` excludes a link to an unkeyed business visit).
 */
export type BusinessMode = "share" | "never" | "ask";
export const BUSINESS_MODES: readonly BusinessMode[] = ["share", "never", "ask"];
export const DEFAULT_BUSINESS_MODE: BusinessMode = "ask";

const isMode = (v: unknown): v is BusinessMode =>
  typeof v === "string" && (BUSINESS_MODES as readonly string[]).includes(v);

export const isBusinessFacts = (facts: FactRecord): boolean => facts.purpose === "business";

/** The author's choice for the share group of `tripId` (their own trip). */
export async function businessMode(c: DbTransaction, tripId: string): Promise<BusinessMode> {
  const trip = await c.trip.findUnique({
    where: { id: tripId },
    select: { shareBusinessVisits: true },
  });
  return isMode(trip?.shareBusinessVisits) ? trip.shareBusinessVisits : DEFAULT_BUSINESS_MODE;
}

async function holdOf(c: DbTransaction, placeVisitId: string) {
  return c.shareBusinessHold.findUnique({ where: { placeVisitId } });
}

async function dropHold(c: DbTransaction, placeVisitId: string): Promise<void> {
  await c.shareBusinessHold.deleteMany({ where: { placeVisitId } });
}

/** Open (or move) the pending hold of a visit; a `private` one is left as it is. */
async function hold(
  c: DbTransaction,
  row: SharedRow,
  groupId: string,
  kind: "create" | "update",
  before: FactRecord | null
): Promise<void> {
  const where = { placeVisitId: row.id };
  const place = { userId: row.userId, groupId, tripId: row.tripId as string };
  const beforeJson = before ? (toJsonFact(before) as Prisma.InputJsonValue) : undefined;
  await c.shareBusinessHold.upsert({
    where,
    create: { ...where, ...place, kind, state: "pending", before: beforeJson },
    update: place,
  });
}

/**
 * An unkeyed visit is about to be shared into `groupId`: whether it may go now. A business visit
 * under `ask` is held instead (or stays held / private); under `never` it stays here.
 */
export async function businessAllowsCreate(
  c: DbTransaction,
  entity: ShareEntity,
  row: SharedRow,
  groupId: string
): Promise<boolean> {
  if (entity !== "placeVisit") return true;
  if (!isBusinessFacts(row.facts)) {
    await dropHold(c, row.id);
    return true;
  }
  const mode = await businessMode(c, row.tripId as string);
  if (mode === "share") {
    await dropHold(c, row.id);
    return true;
  }
  const existing = await holdOf(c, row.id);
  if (mode === "never") {
    if (existing?.state === "pending") await dropHold(c, row.id);
    return false;
  }
  if (existing?.state !== "private") await hold(c, row, groupId, "create", null);
  return false;
}

/**
 * A keyed visit changed: the facts to diff against for the update, or null when the update is
 * held. A shared visit that turns business under `ask` is held with the facts the group last got;
 * one that was shared as business before (approved, or before this gate existed) keeps syncing.
 */
export async function businessUpdateBase(
  c: DbTransaction,
  entity: ShareEntity,
  row: SharedRow,
  before: FactRecord,
  groupId: string
): Promise<FactRecord | null> {
  if (entity !== "placeVisit") return before;
  const existing = await holdOf(c, row.id);
  const heldBase = existing?.kind === "update" && existing.before ? existing.before : null;
  const base = heldBase ? revivedRecord(heldBase) : before;
  const mode = isBusinessFacts(row.facts)
    ? await businessMode(c, row.tripId as string)
    : ("share" as const);
  if (mode === "share") {
    if (existing) await dropHold(c, row.id);
    return base;
  }
  if (mode === "never") return null;
  if (existing) return null;
  if (isBusinessFacts(before)) return before;
  await hold(c, row, groupId, "update", before);
  return null;
}

/** Holds still waiting on the author's trip `tripId`, for `share`/`never` switches. */
export async function pendingHoldsOnTrip(c: DbTransaction, tripId: string) {
  return c.shareBusinessHold.findMany({ where: { tripId, state: "pending" } });
}
