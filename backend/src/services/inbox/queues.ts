/**
 * The inbox's yes/no queues as one feed per queue (the Companion's inbox): each reads the SAME
 * service the web inbox reads, so a queue never disagrees between web and app. An item is
 * `{ kind, id, title, subtitle, at }`; `id` is what `POST /inbox/bulk` takes for that kind.
 */
import { listDocumentSuggestions } from "../documents/linkSuggestions/store";
import { listFriends } from "../friends/view";
import { listCandidates } from "../mailIntake/candidates";
import { listPendingItems } from "../sharing/pending/view";

export const QUEUE_KINDS = ["documentLinks", "entries", "mailIntake", "friends"] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];

export interface QueueItem {
  kind: QueueKind;
  id: string;
  title: string;
  subtitle: string | null;
  /** When the question arose; null where the queue keeps no time (document proposals). */
  at: string | null;
}

const MAX_LABELS = 3;
const labelsOf = (labels: readonly string[]): string | null => {
  const shown = labels.filter(Boolean).slice(0, MAX_LABELS);
  if (shown.length === 0) return null;
  return labels.length > shown.length ? `${shown.join(", ")} …` : shown.join(", ");
};

const LOADERS: Record<QueueKind, (userId: string) => Promise<QueueItem[]>> = {
  /** One item per document; the id is the document's. */
  documentLinks: async (userId) =>
    (await listDocumentSuggestions(userId)).map((d) => ({
      kind: "documentLinks",
      id: d.documentId,
      title: d.displayName,
      subtitle: labelsOf(d.entries.map((e) => e.label)),
      at: null,
    })),
  /** Changes a member of a shared trip made to the caller's linked trip, one item per trip and sender. */
  entries: async (userId) =>
    (await listPendingItems(userId))
      .filter((i) => i.decidedAt === null && i.changes.length > 0)
      .map((i) => ({
        kind: "entries",
        id: i.id,
        title: i.tripName ?? "—",
        subtitle: labelsOf([
          i.actor?.displayName ?? i.remoteActor?.displayName ?? "",
          ...i.changes.map((c) => c.label ?? ""),
        ]),
        at: i.updatedAt,
      })),
  /** The mailbox scan's "probably missing" mails (open and failed; ignored ones are answered). */
  mailIntake: async (userId) =>
    (await listCandidates(userId)).items.map((c) => ({
      kind: "mailIntake",
      id: c.id,
      title: c.subject ?? c.brand ?? c.from ?? "—",
      subtitle: c.from,
      at: c.receivedAt,
    })),
  /** Connection and comparison requests waiting for the caller's answer; the id is the friend key. */
  friends: async (userId) =>
    (await listFriends(userId)).requests.map((f) => ({
      kind: "friends",
      id: f.key,
      title: f.displayName || f.username,
      subtitle: f.origin ?? `@${f.username}`,
      at: f.requestedAt,
    })),
};

export const listQueue = (userId: string, kind: QueueKind): Promise<QueueItem[]> =>
  LOADERS[kind](userId);
