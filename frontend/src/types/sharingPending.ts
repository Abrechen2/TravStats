import type { RemoteActor, ShareEntityType, SharePerson } from "./sharing";
import type { LinkValue } from "./sharingLink";

/** Changes of a linked trip held for confirmation (owner, 2026-11-28; GET /sharing/pending). */
export type PendingChangeKind = "update" | "create" | "delete";

export interface PendingChange {
  /** What the per-change endpoints take. */
  id: string;
  kind: PendingChangeKind;
  entityType: Exclude<ShareEntityType, "trip">;
  entryId: string | null;
  label: string | null;
  /** update: the fact group (`departureTime`, `geometry`, `gate`). */
  field: string | null;
  here: LinkValue | null;
  there: LinkValue | null;
  exact: { here: string; there: string } | null;
  /** Taking it makes the entry worse: pre-unticked, left pending by "apply all". */
  downgrade: boolean;
  /** Both edited it: the person picks one of the two values. */
  conflict: boolean;
  reason: "deleted" | "movedOut" | null;
  /** Server-judged: nothing a person could see (equal facts, a point under 100 m away). */
  moot?: boolean;
  /** create of a shared document: its name, format and size; the bytes come on apply. */
  document?: { name: string | null; format: string; sizeBytes: number } | null;
  /** create: the entry's earliest day (`YYYY-MM-DD`), for the far-from-trip warning. */
  entryDay?: string | null;
}

export interface PendingItem {
  id: string;
  tripId: string;
  tripName: string | null;
  /** The receiving trip's own dates (`YYYY-MM-DD`), when it has them. */
  tripStartDay?: string | null;
  tripEndDay?: string | null;
  actor: SharePerson | null;
  remoteActor: RemoteActor | null;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
  applied: number;
  rejected: number;
  /** Server-judged: open and every change moot; closed by keeping the reader's own values. */
  moot?: boolean;
  changes: PendingChange[];
}

export interface PendingDecision {
  decided: number;
  skipped: number;
  item: PendingItem | null;
}

export type ShareChangesMode = "confirm" | "auto";
