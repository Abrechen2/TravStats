/**
 * Bulk answers for the queue kinds (documentLinks, entries, mailIntake, friends), each through the
 * same service the per-item route calls.
 *
 * Accept takes only what needs no further decision. Two things always do and stay in the inbox as
 * `skipped`: a friend request (accepting shares the caller's own data with that person, so it is
 * answered per item, with the switches in front of them: `CONFIRMATION_REQUIRED`) and a pending
 * shared change that carries a conflict, a downgrade or a delete (`needsInput`).
 */
import { prisma } from "../../db";
import {
  acceptDocumentSuggestions,
  dismissDocumentSuggestions,
} from "../documents/linkSuggestions/store";
import { declineFriend } from "../friends/actions";
import { ignoreCandidates, startImport } from "../mailIntake/candidates";
import { decidePending } from "../sharing/pending/decide";
import { pendingItemView } from "../sharing/pending/view";
import type { BulkResult } from "./bulk";

export const QUEUE_BULK_KINDS = ["documentLinks", "entries", "mailIntake", "friends"] as const;
export type QueueBulkKind = (typeof QUEUE_BULK_KINDS)[number];
export const isQueueBulkKind = (kind: string): kind is QueueBulkKind =>
  (QUEUE_BULK_KINDS as readonly string[]).includes(kind);

/** The reason an item that needs the person's own look at it stays in the inbox. */
export const CONFIRMATION_REQUIRED = "CONFIRMATION_REQUIRED";

type Outcome = Omit<BulkResult, "kind" | "id">;
const done: Outcome = { outcome: "done" };
const notFound = (): Outcome => ({ outcome: "failed", reason: "NOT_FOUND" });

async function acceptEntries(userId: string, id: string): Promise<Outcome> {
  const view = await pendingItemView(prisma, userId, id);
  if (!view || view.decidedAt !== null) return notFound();
  // "Apply all" itself leaves downgrades and deletes open; a conflict needs the person's pick.
  const plain = view.changes.every((c) => !c.conflict && !c.downgrade && c.kind !== "delete");
  if (!plain || view.changes.length === 0) return { outcome: "skipped", reason: "needsInput" };
  await decidePending(userId, id, "apply");
  return done;
}

async function acceptMail(userId: string, id: string): Promise<Outcome> {
  // The same refusal as the per-item import: no source, switched off, or no such candidate.
  await startImport(userId, [id]);
  return done;
}

export async function acceptQueueItem(
  userId: string,
  kind: QueueBulkKind,
  id: string
): Promise<Outcome> {
  switch (kind) {
    case "documentLinks":
      await acceptDocumentSuggestions(userId, id);
      return done;
    case "entries":
      return acceptEntries(userId, id);
    case "mailIntake":
      return acceptMail(userId, id);
    case "friends":
      return { outcome: "skipped", reason: CONFIRMATION_REQUIRED };
  }
}

export async function rejectQueueItem(
  userId: string,
  kind: QueueBulkKind,
  id: string
): Promise<Outcome> {
  switch (kind) {
    case "documentLinks":
      return (await dismissDocumentSuggestions(userId, id)) > 0 ? done : notFound();
    case "entries":
      await decidePending(userId, id, "reject");
      return done;
    case "mailIntake":
      return (await ignoreCandidates(userId, [id])).ignored > 0 ? done : notFound();
    case "friends":
      await declineFriend(userId, id);
      return done;
  }
}
