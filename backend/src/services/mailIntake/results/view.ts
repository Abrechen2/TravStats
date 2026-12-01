/**
 * A stored mail import result as the clients read it, and the actions it allows
 * (spec 2026-11-30-mail-import-results, "Result" and "States and their actions").
 */
import type { MailImportResult } from "../../../prisma";

export const RESULT_STATES = [
  "recorded",
  "documentMissing",
  "new",
  "ambiguous",
  "update",
  "cancellation",
  "nothingFound",
  "error",
] as const;
export type ResultState = (typeof RESULT_STATES)[number];

export const RESULT_ACTIONS = [
  "attach",
  "create",
  "assign",
  "applyUpdate",
  "applyCancellation",
  "dismiss",
  "retry",
] as const;
export type ResultAction = (typeof RESULT_ACTIONS)[number];

/** The kinds the server can create an entry for from the parsed payload (`place` = activity). */
export const CREATABLE_KINDS: ReadonlySet<string> = new Set([
  "flight",
  "lodging",
  "rail",
  "rental",
  "cruise",
  "ferry",
  "place",
]);
/** The entry types `applyUpdate` and `applyCancellation` can write. */
export const UPDATABLE_TYPES: ReadonlySet<string> = new Set([
  "flight",
  "lodgingStay",
  "railJourney",
  "rentalBooking",
  "cruise",
  "ferryJourney",
]);

export interface EntryRefView {
  type: string;
  id: string;
  parentId?: string;
  label?: string | null;
}

export interface ChangeView {
  intent: "change" | "cancellation";
  target: EntryRefView;
  fields: Array<{ field: string; before: string | null; after: string | null }>;
  summary: string;
}

export interface ResultView {
  resultId: string;
  runId: string | null;
  mailId: string | null;
  candidateId: string | null;
  receivedAt: string | null;
  from: string | null;
  subject: string | null;
  state: ResultState;
  kind: string | null;
  provider: string | null;
  startDate: string | null;
  endDate: string | null;
  label: string | null;
  bookingReference: string | null;
  payload: unknown;
  existingEntry: EntryRefView | null;
  candidates: Array<EntryRefView & { reason: string }>;
  suggestedTrips: Array<{ id: string; name: string; reason: string }>;
  documentId: string | null;
  allowedActions: ResultAction[];
  error: { code: string; retryable: boolean } | null;
  change: ChangeView | null;
  resolution: {
    action: string;
    at: string;
    auto: boolean;
    entry: EntryRefView | null;
    undoToken: string | null;
    dismissReason: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface MailFacts {
  receivedAt: Date | null;
  fromAddress: string | null;
  subject: string | null;
}

const asArray = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

/** What the user may do with an OPEN result. A resolved one allows nothing but its undo. */
export function allowedActionsOf(
  row: Pick<MailImportResult, "state" | "kind" | "documentId" | "errorRetryable"> & {
    change?: unknown;
  }
): ResultAction[] {
  const creatable = !!row.kind && CREATABLE_KINDS.has(row.kind);
  const hasDocument = !!row.documentId;
  const change = row.change as ChangeView | null | undefined;
  switch (row.state as ResultState) {
    case "documentMissing":
      return hasDocument ? ["attach", "dismiss"] : ["dismiss"];
    case "new":
      return [
        ...(creatable ? (["create"] as const) : []),
        ...(hasDocument ? (["assign"] as const) : []),
        "dismiss",
      ];
    case "ambiguous":
      return [
        ...(hasDocument ? (["assign"] as const) : []),
        ...(creatable ? (["create"] as const) : []),
        "dismiss",
      ];
    case "update": {
      const updatable =
        !!change && change.fields.length > 0 && UPDATABLE_TYPES.has(change.target.type);
      return [
        ...(updatable ? (["applyUpdate"] as const) : []),
        ...(hasDocument ? (["attach"] as const) : []),
        "dismiss",
      ];
    }
    case "cancellation": {
      const cancellable =
        !!change && change.fields.length > 0 && UPDATABLE_TYPES.has(change.target.type);
      return [
        ...(cancellable ? (["applyCancellation"] as const) : []),
        ...(hasDocument ? (["attach"] as const) : []),
        "dismiss",
      ];
    }
    case "nothingFound":
      return hasDocument ? ["retry", "dismiss"] : ["dismiss"];
    case "error":
      return row.errorRetryable ? ["retry", "dismiss"] : ["dismiss"];
    default:
      return [];
  }
}

export function viewOf(
  row: MailImportResult,
  mail: MailFacts | null,
  payload: unknown
): ResultView {
  const resolved = row.resolution !== null;
  return {
    resultId: row.id,
    runId: row.runId,
    mailId: row.messageId,
    candidateId: row.candidateId,
    receivedAt: mail?.receivedAt ? mail.receivedAt.toISOString() : null,
    from: mail?.fromAddress ?? null,
    subject: mail?.subject ?? null,
    state: row.state as ResultState,
    kind: row.kind,
    provider: row.provider,
    startDate: row.startDate,
    endDate: row.endDate,
    label: row.label,
    bookingReference: row.bookingReference,
    payload: payload ?? null,
    existingEntry: (row.existingEntry as EntryRefView | null) ?? null,
    candidates: asArray(row.candidates),
    suggestedTrips: asArray(row.suggestedTrips),
    documentId: row.documentId,
    allowedActions: resolved ? [] : allowedActionsOf(row),
    error: row.errorCode ? { code: row.errorCode, retryable: row.errorRetryable } : null,
    change: (row.change as ChangeView | null) ?? null,
    resolution: resolved
      ? {
          action: row.resolution!,
          at: (row.resolvedAt ?? row.updatedAt).toISOString(),
          auto: row.auto,
          entry: (row.resolvedEntry as EntryRefView | null) ?? null,
          undoToken: row.undoToken,
          dismissReason: row.dismissReason,
        }
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
