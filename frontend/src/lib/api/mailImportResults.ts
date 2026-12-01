/**
 * Mail import results (server spec docs/superpowers/specs/2026-11-30-mail-import-results.md):
 * the server reads and matches each mail; the client offers exactly `allowedActions`.
 */
import { api } from "./client";

const base = "/mail-intake";

export const MAIL_RESULT_STATES = [
  "recorded",
  "documentMissing",
  "new",
  "ambiguous",
  "update",
  "cancellation",
  "nothingFound",
  "error",
] as const;
export type MailResultState = (typeof MAIL_RESULT_STATES)[number];

export type MailResultAction =
  "attach" | "create" | "assign" | "applyUpdate" | "applyCancellation" | "dismiss" | "retry";

export interface MailResultEntry {
  type: string;
  id: string;
  parentId?: string;
  label?: string | null;
}

export interface MailImportResult {
  resultId: string;
  runId: string | null;
  mailId: string | null;
  subject: string | null;
  from: string | null;
  receivedAt: string | null;
  state: MailResultState;
  kind: string | null;
  provider: string | null;
  startDate: string | null;
  endDate: string | null;
  label: string | null;
  bookingReference: string | null;
  /** What the server read from the mail (domain-shaped), or null. */
  payload?: unknown;
  existingEntry: MailResultEntry | null;
  candidates: Array<MailResultEntry & { reason: string }>;
  suggestedTrips: Array<{ id: string; name: string; reason: string }>;
  allowedActions: MailResultAction[];
  error: { code: string; retryable: boolean } | null;
  change: {
    intent: "change" | "cancellation";
    target: MailResultEntry;
    fields: Array<{ field: string; before: string | null; after: string | null }>;
    summary: string;
  } | null;
  resolution: {
    action: string;
    auto: boolean;
    entry: MailResultEntry | null;
    undoToken: string | null;
  } | null;
}

export interface MailResultMail {
  subject: string | null;
  from: string | null;
  date: string | null;
  text: string;
  /** Sanitised by the server; show ONLY in a sandboxed iframe. */
  html?: string;
}

export interface MailImportRun {
  jobId: string;
  status: "running" | "succeeded" | "failed";
  done: number;
  total: number;
  error: string | null;
}

export interface MailActionAnswer {
  result: MailImportResult;
  entry: MailResultEntry | null;
  undoToken: string | null;
}

const ROUTE: Record<Exclude<MailResultAction, "retry">, string> = {
  attach: "attach",
  create: "create",
  assign: "assign",
  applyUpdate: "apply-update",
  applyCancellation: "apply-cancellation",
  dismiss: "dismiss",
};

export const mailImportResultsApi = {
  start: async (body: {
    all?: boolean;
    mailIds?: string[];
  }): Promise<{ jobId: string; total: number }> =>
    (await api.post<{ jobId: string; total: number }>(`${base}/import-jobs`, body)).data,
  runResults: async (
    jobId: string,
    cursor?: string | null
  ): Promise<{ run: MailImportRun; items: MailImportResult[]; nextCursor: string | null }> =>
    (
      await api.get(`${base}/import-jobs/${jobId}/results`, {
        params: { limit: 50, ...(cursor ? { cursor } : {}) },
      })
    ).data,
  /** The open results, and how many mails "Alle auswerten" would read that have no result yet
   * (null from a server before 2.8.0-rc.59). */
  open: async (): Promise<{ items: MailImportResult[]; unevaluatedCount: number | null }> => {
    const { data } = await api.get<{ items: MailImportResult[]; unevaluatedCount?: number }>(
      `${base}/results`,
      { params: { limit: 50 } }
    );
    return { items: data.items, unevaluatedCount: data.unevaluatedCount ?? null };
  },
  /** The original mail of a result (server 2.8.0-rc.61 and later). */
  mail: async (resultId: string): Promise<MailResultMail> =>
    (await api.get<MailResultMail>(`${base}/results/${resultId}/mail`)).data,
  act: async (
    resultId: string,
    action: Exclude<MailResultAction, "retry">,
    body: object = {}
  ): Promise<MailActionAnswer> =>
    (await api.post<MailActionAnswer>(`${base}/results/${resultId}/${ROUTE[action]}`, body)).data,
  retry: async (resultId: string): Promise<{ jobId: string; total: number }> =>
    (await api.post<{ jobId: string; total: number }>(`${base}/results/${resultId}/retry`, {}))
      .data,
  undo: async (undoToken: string): Promise<MailImportResult> =>
    (await api.post<{ result: MailImportResult }>(`${base}/results/undo`, { undoToken })).data
      .result,
};
