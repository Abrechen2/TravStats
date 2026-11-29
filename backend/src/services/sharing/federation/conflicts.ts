/**
 * Changed at the same time on two servers (spec 2026-10-20 F6, phase F-S4d). Locally one database
 * orders the writes and the last one wins; two servers can each apply their own edit and then
 * receive the other's, and would end swapped. So a change from another server is written only
 * where the copy still holds the value the sender held before; where it does not, NOTHING is
 * written on either side and both people get a `conflict` notice showing their value and the
 * other one.
 *
 * Either answer is an ordinary write that propagates with a fresh `before`:
 * - **theirs** — the other value is written onto the caller's copy; the other side already holds
 *   it, finds its copy equal to the change and closes its own conflict notice;
 * - **mine** — the caller's value is sent again with the other value as its `before`, which the
 *   other side still holds, so it applies there.
 * The group converges after one human decision. An answer against a copy that moved since the
 * notice is refused (`SHARE_REMOTE_CONFLICT_STALE`), naming the facts.
 */
import { prisma, type DbTransaction } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import type { Prisma } from "../../../prisma";
import { shareEntityTypeSchema } from "../../../schemas/sharing";
import { ADAPTERS, type ShareEntity, type SharedRow } from "../adapters";
import { jsonSubset, revivedRecord, type FactRecord } from "../factValues";
import { equivalentFact } from "../houseEquivalence";
import type { MemberTrip } from "../members";
import {
  noticeMeta,
  recordEntryNotice,
  shareSnapshot,
  propagateWrite,
  spreadUpdate,
  SHARE_TX_TIMEOUT_MS,
} from "../propagate";
import type { ChangeAuthor } from "./outbound";
import { remoteShareError } from "./errors";

const asObject = (v: Prisma.JsonValue | null): Prisma.JsonObject =>
  v && typeof v === "object" && !Array.isArray(v) ? v : {};

/** The facts of the open conflict notices `userId` holds for one entry. */
async function openConflictKeys(
  c: DbTransaction,
  userId: string,
  groupId: string,
  shareKey: string
) {
  const rows = await c.shareNotice.findMany({
    where: { userId, groupId, entityKey: shareKey, kind: "conflict", undoneAt: null },
    select: { id: true, after: true },
  });
  return rows.map((r) => ({
    id: r.id,
    keys: Object.keys(asObject(asObject(r.after).facts ?? null)),
  }));
}

export interface ConflictInput {
  recipient: MemberTrip;
  groupId: string;
  author: ChangeAuthor;
  entity: ShareEntity;
  copy: SharedRow;
  /** The other side's values, as this server's facts, for the facts in conflict. */
  theirs: FactRecord;
  keys: readonly string[];
}

/**
 * A `conflict` notice for the person whose copy holds `copy`. Each side writes one whatever way
 * the conflict reached it (as receiver, or through the acknowledgement as sender); a second for
 * facts an open notice already shows is not written.
 */
export async function recordConflict(c: DbTransaction, input: ConflictInput): Promise<void> {
  const key = input.copy.shareKey as string;
  const open = await openConflictKeys(c, input.recipient.userId, input.groupId, key);
  const shown = new Set(open.flatMap((o) => o.keys));
  if (input.keys.every((k) => shown.has(k))) return;
  await recordEntryNotice(c, {
    recipient: input.recipient,
    groupId: input.groupId,
    author: input.author,
    kind: "conflict",
    entity: input.entity,
    shareKey: key,
    before: { facts: jsonSubset(input.copy.facts, input.keys), zones: input.copy.zones },
    after: {
      ...noticeMeta(input.copy, input.recipient, input.copy.id),
      facts: jsonSubset(input.theirs, input.keys),
    },
  });
}

/**
 * A change arrived that the copy already holds: the conflict its notices showed is settled, so
 * those notices close (the other side chose the same value, or "theirs").
 */
export async function settleConflicts(
  c: DbTransaction,
  userId: string,
  groupId: string,
  shareKey: string,
  keys: readonly string[]
): Promise<void> {
  if (keys.length === 0) return;
  const open = await openConflictKeys(c, userId, groupId, shareKey);
  const settled = open.filter((o) => o.keys.length > 0 && o.keys.every((k) => keys.includes(k)));
  if (settled.length === 0) return;
  const now = new Date();
  await c.shareNotice.updateMany({
    where: { id: { in: settled.map((o) => o.id) } },
    data: { undoneAt: now, readAt: now },
  });
}

export interface ConflictAnswer {
  resolved: true;
  entryId: string;
  /** The copy already held the other value: the notice only closed. */
  alreadySettled?: true;
}

const unavailable = () =>
  new AppError("This conflict was already answered", 409, "SHARE_UNDO_UNAVAILABLE");

/** Answer a conflict notice: take the other value (`theirs`) or keep one's own (`mine`). */
export async function resolveConflict(
  userId: string,
  noticeId: string,
  choice: "mine" | "theirs"
): Promise<ConflictAnswer> {
  const notice = await prisma.shareNotice.findFirst({ where: { id: noticeId, userId } });
  if (!notice) throw new AppError("Notice not found", 404, "SHARE_NOTICE_NOT_FOUND");
  if (notice.kind !== "conflict" || notice.undoneAt) throw unavailable();
  const type = shareEntityTypeSchema.safeParse(notice.entityType);
  if (!type.success || type.data === "trip" || !notice.groupId || !notice.entityKey)
    throw unavailable();
  const entity = type.data;
  const { groupId, entityKey } = notice;
  const mine = revivedRecord(asObject(notice.before).facts ?? null);
  const theirs = revivedRecord(asObject(notice.after).facts ?? null);
  const keys = Object.keys(theirs);
  if (keys.length === 0) throw unavailable();

  const outcome = await prisma.$transaction(
    async (tx): Promise<ConflictOutcome> => {
      const adapter = ADAPTERS[entity];
      const own = (await adapter.copiesOf(tx, entityKey, groupId)).find((r) => r.userId === userId);
      if (!own)
        throw new AppError("Your copy of this entry no longer exists", 409, "SHARE_COPY_NOT_FOUND");
      // The answer is kept on the notice, so the inbox's done line can say which (rc.52).
      const close = (resolution: "mine" | "theirs" | "settled" = choice) =>
        tx.shareNotice.update({
          where: { id: notice.id },
          data: {
            undoneAt: new Date(),
            readAt: notice.readAt ?? new Date(),
            after: { ...asObject(notice.after), resolution },
          },
        });
      // Facts the copy holds the other value of by now (their answer, or a link that merged them,
      // rc.52) are no longer in conflict; with none left the notice only closes.
      const open = keys.filter((k) => !equivalentFact(entity, k, own.facts[k], theirs[k]));
      if (open.length === 0) {
        await close("settled");
        return { kind: "done", result: { resolved: true, entryId: own.id, alreadySettled: true } };
      }
      const moved = open.filter((k) => !equivalentFact(entity, k, own.facts[k], mine[k]));
      if (moved.length > 0) {
        // Stale (rc.52: the answer failed for good, a dead button). The notice is refreshed to
        // the values the copy holds now, so the person decides again on what is really there.
        await tx.shareNotice.update({
          where: { id: notice.id },
          data: {
            before: { ...asObject(notice.before), facts: jsonSubset(own.facts, open) },
            after: { ...asObject(notice.after), facts: jsonSubset(theirs, open) },
          },
        });
        return { kind: "stale", moved };
      }
      const theirsOpen = Object.fromEntries(open.map((k) => [k, theirs[k]]));
      if (choice === "theirs") {
        const snapshot = await shareSnapshot(tx, entity, own.id);
        await adapter.apply(tx, own, theirsOpen, open, mine);
        await close();
        await propagateWrite(tx, userId, entity, own.id, snapshot);
      } else {
        // Nothing changes here; the own value goes out again with the other one as `before`.
        await close();
        await spreadUpdate(
          tx,
          adapter,
          { groupId, author: { kind: "user", id: userId }, via: [userId], fromOrigin: null },
          own,
          { ...own.facts, ...theirsOpen }
        );
      }
      return { kind: "done", result: { resolved: true, entryId: own.id } };
    },
    { timeout: SHARE_TX_TIMEOUT_MS }
  );
  if (outcome.kind === "done") return outcome.result;
  // Thrown after the commit, so the refreshed notice stays: the client re-reads and asks again.
  throw remoteShareError(
    "SHARE_REMOTE_CONFLICT_STALE",
    409,
    `Changed since this conflict: ${outcome.moved.join(", ")}`,
    { userId },
    { fields: outcome.moved.join(","), refreshed: "true" }
  );
}

type ConflictOutcome =
  { kind: "done"; result: ConflictAnswer } | { kind: "stale"; moved: string[] };
