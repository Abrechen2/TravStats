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

/** Remember a visit as kept back for good (Privat lassen, or a shared one under `never`). */
async function keepPrivate(c: DbTransaction, row: SharedRow, groupId: string, before: FactRecord) {
  const where = { placeVisitId: row.id };
  const place = { userId: row.userId, groupId, tripId: row.tripId as string };
  await c.shareBusinessHold.upsert({
    where,
    create: {
      ...where,
      ...place,
      kind: "update",
      state: "private",
      before: toJsonFact(before) as Prisma.InputJsonValue,
    },
    update: { ...place, state: "private" },
  });
}

/**
 * An unkeyed visit is about to be shared into `groupId`: whether it may go now. A visit kept
 * private stays so under every mode; a business visit under `ask` is held instead, under
 * `never` it stays here.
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
  const existing = await holdOf(c, row.id);
  if (existing?.state === "private") return false;
  const mode = await businessMode(c, row.tripId as string);
  if (mode === "share") {
    if (existing) await dropHold(c, row.id);
    return true;
  }
  if (mode === "never") {
    if (existing) await dropHold(c, row.id);
    return false;
  }
  await hold(c, row, groupId, "create", null);
  return false;
}

/**
 * A keyed visit changed: the facts to diff against for the update, or null when the update is
 * held. A visit kept private stays so under every mode. A shared visit that turns business under
 * `ask` is held with the facts the group last got; one shared as business before (released, or
 * before this gate existed) keeps syncing. Under `never` a shared business visit is kept private
 * from its first change on, so switching back to `ask` never lets it sync unasked.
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
  if (!isBusinessFacts(row.facts)) {
    if (existing) await dropHold(c, row.id);
    return base;
  }
  if (existing?.state === "private") return null;
  const mode = await businessMode(c, row.tripId as string);
  if (existing) {
    if (mode !== "share") return null;
    await dropHold(c, row.id);
    return base;
  }
  if (mode === "share") return before;
  if (mode === "never") {
    await keepPrivate(c, row, groupId, before);
    return null;
  }
  if (isBusinessFacts(before)) return before;
  await hold(c, row, groupId, "update", before);
  return null;
}

/**
 * A link pairs this visit with the other account's own visit (`linkSettle.ts`): whether the pair
 * must be left unsettled because this side is a business visit not cleared for the group. Under
 * `ask` the visit is held as an update against the facts the other side holds (`otherFacts`), so
 * "Teilen" sends exactly the difference; under `never` it is kept private. Only a visit on its
 * owner's own trip here is judged; a row from another server is that server's to gate.
 */
export async function businessPairHeld(
  c: DbTransaction,
  entity: ShareEntity,
  row: SharedRow,
  otherFacts: FactRecord,
  groupId: string
): Promise<boolean> {
  if (entity !== "placeVisit" || !row.tripId || !isBusinessFacts(row.facts)) return false;
  const own = await c.trip.findFirst({
    where: { id: row.tripId, userId: row.userId },
    select: { id: true },
  });
  if (!own) return false;
  const existing = await holdOf(c, row.id);
  if (existing?.state === "private") return true;
  if (existing) {
    await c.shareBusinessHold.update({
      where: { id: existing.id },
      data: {
        groupId,
        kind: "update",
        before: existing.before ?? (toJsonFact(otherFacts) as Prisma.InputJsonValue),
      },
    });
    return true;
  }
  const mode = await businessMode(c, row.tripId);
  if (mode === "share") return false;
  if (mode === "never") await keepPrivate(c, row, groupId, otherFacts);
  else await hold(c, row, groupId, "update", otherFacts);
  return true;
}
