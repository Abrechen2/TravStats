/** Reading mail import results: per run (as they finish) and the account's open ones. */
import { prisma } from "../../../db";
import type { MailImportResult, Prisma } from "../../../prisma";
import { AppError } from "../../../middleware/errorHandler";
import { ownResult } from "./actions";
import { countUnevaluated, startResultsRun } from "./run";
import { allowedActionsOf, viewOf, type ResultState, type ResultView } from "./view";

export interface Page {
  cursor?: string;
  limit: number;
  state?: ResultState;
}

interface Cursor {
  at: Date;
  id: string;
}

function decodeCursor(value: string | undefined): Cursor | null {
  if (!value) return null;
  const [at, id] = Buffer.from(value, "base64url").toString("utf8").split("|");
  const date = new Date(at ?? "");
  if (!id || Number.isNaN(date.getTime())) {
    throw new AppError("Invalid cursor", 400, "VALIDATION_FAILED");
  }
  return { at: date, id };
}

const encodeCursor = (row: MailImportResult) =>
  Buffer.from(`${row.evaluatedAt.toISOString()}|${row.id}`, "utf8").toString("base64url");

export async function viewRows(rows: MailImportResult[]): Promise<ResultView[]> {
  const messageIds = rows.map((r) => r.messageId).filter((id): id is string => !!id);
  const documentIds = rows.map((r) => r.documentId).filter((id): id is string => !!id);
  const [messages, documents] = await Promise.all([
    prisma.mailIntakeMessage.findMany({
      where: { id: { in: messageIds } },
      select: { id: true, receivedAt: true, fromAddress: true, subject: true },
    }),
    prisma.document.findMany({
      where: { id: { in: documentIds } },
      select: { id: true, parsedPayload: true },
    }),
  ]);
  const mailById = new Map(messages.map((m) => [m.id, m]));
  const payloadById = new Map(documents.map((d) => [d.id, d.parsedPayload]));
  return rows.map((row) =>
    viewOf(
      row,
      row.messageId ? (mailById.get(row.messageId) ?? null) : null,
      row.documentId ? (payloadById.get(row.documentId) ?? null) : null
    )
  );
}

export async function viewRow(row: MailImportResult): Promise<ResultView> {
  return (await viewRows([row]))[0];
}

export async function viewResult(userId: string, resultId: string): Promise<ResultView> {
  return viewRow(await ownResult(userId, resultId));
}

async function page(
  where: Prisma.MailImportResultWhereInput,
  { cursor, limit }: Page,
  direction: "asc" | "desc"
): Promise<{ items: ResultView[]; nextCursor: string | null }> {
  const after = decodeCursor(cursor);
  const beyond = direction === "asc" ? "gt" : "lt";
  const rows = await prisma.mailImportResult.findMany({
    where: after
      ? {
          AND: [
            where,
            {
              OR: [
                { evaluatedAt: { [beyond]: after.at } },
                { evaluatedAt: after.at, id: { [beyond]: after.id } },
              ],
            },
          ],
        }
      : where,
    orderBy: [{ evaluatedAt: direction }, { id: direction }],
    take: limit + 1,
  });
  const shown = rows.slice(0, limit);
  const last = shown[shown.length - 1];
  return {
    items: await viewRows(shown),
    // A run's list is polled while it grows: its cursor always points after the last item shown.
    nextCursor: last && (rows.length > limit || direction === "asc") ? encodeCursor(last) : null,
  };
}

export function listRunResults(userId: string, runId: string, options: Page) {
  return page(
    { userId, runId, ...(options.state ? { state: options.state } : {}) },
    options,
    "asc"
  );
}

export async function listOpenResults(userId: string, options: Page) {
  const [listed, unevaluatedCount] = await Promise.all([
    page(
      { userId, resolution: null, ...(options.state ? { state: options.state } : {}) },
      options,
      "desc"
    ),
    countUnevaluated(userId),
  ]);
  return { ...listed, unevaluatedCount };
}

/** "Erneut lesen": a run over this one mail that reads its kept original again. */
export async function retryResult(userId: string, resultId: string) {
  const row = await ownResult(userId, resultId);
  if (row.resolution || !allowedActionsOf(row).includes("retry")) {
    throw new AppError(
      "This action is not offered for the result",
      409,
      "MAIL_RESULT_ACTION_NOT_ALLOWED"
    );
  }
  return row.messageId
    ? startResultsRun(userId, { mailIds: [row.messageId], reparse: true })
    : startResultsRun(userId, { candidateIds: row.candidateId ? [row.candidateId] : [] });
}
