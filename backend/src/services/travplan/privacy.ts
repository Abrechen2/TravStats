/**
 * What each member sees and may change (spec 2026-10-17 §6.1, §6.2, D3).
 *
 * A pure layer: the store resolves who is acting and which members are active, this file decides.
 * Personal packing items and member notes are filtered out of the view (never merely hidden by
 * the client), and an operation that would reach another member's part is refused as if that part
 * did not exist.
 */
import { AppError } from "../../middleware/errorHandler";
import { canonical } from "./canonical";
import type { PlanOperation, PlanPacking, PlanState } from "./types";

export interface Actor {
  memberId: string;
  isOwner: boolean;
}

/** Is this personal item the actor's? An item with no owner predates members: the owner's. */
function isMine(item: PlanPacking, actor: Actor): boolean {
  return item.ownerMemberId === actor.memberId || (item.ownerMemberId === null && actor.isOwner);
}

/** The state as `actor` may see it. */
export function visibleState(state: PlanState, actor: Actor): PlanState {
  return {
    ...state,
    packing: state.packing.filter((p) => p.scope === "shared" || isMine(p, actor)),
    memberNotes: state.memberNotes.filter((n) => n.memberId === actor.memberId),
  };
}

const notFound = () => new AppError("Plan item not found", 404, "PLAN_ITEM_NOT_FOUND");
const ownerOnly = () => new AppError("Only the plan's owner may do this", 403, "PLAN_OWNER_ONLY");
const unknownMember = () => new AppError("Not a member of this plan", 400, "PLAN_MEMBER_UNKNOWN");

/** Operations that write to the OWNER's logbook; an editor confirms nothing there (§6.1). */
const LOGBOOK_OPERATIONS = new Set([
  "link_actual",
  "refresh_existing",
  "handover",
  "station_handover",
  "station_withdraw",
]);

/**
 * What a batch may carry: plain edits of the plan document. Everything with its own transaction
 * work (undo, executions, the logbook, packing on the trip's list, proposals, member notes) and
 * a batch itself is refused, so a batch is one pure state change that one undo can restore.
 */
const BATCH_FORBIDDEN = new Set([
  "batch",
  "undo",
  "execution",
  "handover",
  "station_handover",
  "station_withdraw",
  "proposal",
  "member_note",
  "refresh_existing",
  "link_actual",
]);
export function assertBatchable(operations: readonly PlanOperation[]): void {
  for (const op of operations) {
    const packing = (op.type === "upsert" || op.type === "remove") && op.collection === "packing";
    if (BATCH_FORBIDDEN.has(op.type) || packing)
      throw new AppError(
        `A batch cannot contain "${op.type}"`,
        400,
        "PLAN_BATCH_OPERATION_NOT_ALLOWED"
      );
  }
}

/** Does this operation (or one inside a batch) change the plan's settings? */
export const touchesSettings = (op: PlanOperation): boolean =>
  op.type === "settings" || (op.type === "batch" && op.operations.some(touchesSettings));

/** The summary of an operation, as stored on its receipt and told to the other members. */
export function summaryOf(operation: PlanOperation): string {
  return "collection" in operation ? `${operation.type}:${operation.collection}` : operation.type;
}

/** A receipt summary that touched the owner's logbook. */
export function isLogbookSummary(summary: string): boolean {
  const type = summary.split(":")[0];
  return type === "execution" || LOGBOOK_OPERATIONS.has(type);
}

/**
 * Refuses what the actor may not do and returns the operation to apply (a personal packing item
 * is always stamped with its writer).
 * @param activeMemberIds members an item may be assigned to or a cost split between
 */
export function authorizeOperation(
  operation: PlanOperation,
  state: PlanState,
  actor: Actor,
  activeMemberIds: ReadonlySet<string>
): PlanOperation {
  if (operation.type === "batch") {
    assertBatchable(operation.operations);
    return {
      ...operation,
      operations: operation.operations.map((op) =>
        authorizeOperation(op, state, actor, activeMemberIds)
      ),
    };
  }
  if (!actor.isOwner) {
    if (LOGBOOK_OPERATIONS.has(operation.type)) throw ownerOnly();
    if (operation.type === "execution") {
      const item = state.items.find((i) => i.id === operation.id);
      if (operation.execution === "confirmed" || item?.execution === "confirmed") throw ownerOnly();
    }
    if (
      operation.type === "settings" &&
      operation.values.ai !== undefined &&
      canonical(operation.values.ai) !== canonical(state.ai)
    )
      throw ownerOnly();
  }
  if (operation.type === "upsert" && operation.collection === "packing") {
    const existing = state.packing.find((p) => p.id === operation.value.id);
    if (existing && existing.scope === "personal" && !isMine(existing, actor)) throw notFound();
    const value = { ...operation.value };
    if (value.scope === "personal") value.ownerMemberId = actor.memberId;
    else {
      // A client that predates members sends no key: keep who brings it.
      if (!("ownerMemberId" in value)) value.ownerMemberId = existing?.ownerMemberId ?? null;
      const brings = value.ownerMemberId;
      if (brings !== null && (typeof brings !== "string" || !activeMemberIds.has(brings)))
        throw unknownMember();
    }
    return { ...operation, value };
  }
  if (operation.type === "remove" && operation.collection === "packing") {
    const existing = state.packing.find((p) => p.id === operation.id);
    if (existing && existing.scope === "personal" && !isMine(existing, actor)) throw notFound();
  }
  if (operation.type === "upsert" && operation.collection === "costs") {
    const split = operation.value.splitMemberIds;
    if (Array.isArray(split) && !split.every((id) => activeMemberIds.has(String(id))))
      throw unknownMember();
  }
  return operation;
}

/**
 * An undo restores a snapshot, so it is cut down to what the actor could have done by hand:
 *  - every member's own personal parts stay as they are NOW (packing items and notes of members
 *    other than the actor are taken from the current state, never from the snapshot);
 *  - a co-planner may undo only their own change, and a receipt that names no author or no known
 *    operation is refused (fail closed), because it cannot be shown to be theirs;
 *  - a co-planner's undo keeps the owner-only fields (AI policy) as they are now and may not
 *    change anything the logbook reads (executions, handover mark).
 */
export function constrainUndo(
  current: PlanState,
  restored: PlanState,
  actor: Actor,
  change: { actorMemberId: string | null; summary: string }
): PlanState {
  const merged: PlanState = {
    ...restored,
    packing: [
      ...restored.packing.filter((p) => p.scope === "shared" || isMine(p, actor)),
      ...current.packing.filter((p) => p.scope === "personal" && !isMine(p, actor)),
    ],
    memberNotes: [
      ...restored.memberNotes.filter((n) => n.memberId === actor.memberId),
      ...current.memberNotes.filter((n) => n.memberId !== actor.memberId),
    ],
  };
  if (actor.isOwner) return merged;
  if (!change.actorMemberId || change.actorMemberId !== actor.memberId || !change.summary)
    throw ownerOnly();
  if (isLogbookSummary(change.summary)) throw ownerOnly();
  const logbook = (st: PlanState) =>
    canonical({
      handoverRevision: st.handoverRevision,
      executions: st.items.map((i) => [i.id, i.execution]),
    });
  if (logbook(current) !== logbook(merged)) throw ownerOnly();
  return { ...merged, ai: current.ai };
}

/** Sets (or, for empty text, clears) the actor's own note. */
export function applyMemberNote(state: PlanState, memberId: string, text: string): PlanState {
  const others = state.memberNotes.filter((n) => n.memberId !== memberId);
  return { ...state, memberNotes: text.trim() ? [...others, { memberId, text }] : others };
}
