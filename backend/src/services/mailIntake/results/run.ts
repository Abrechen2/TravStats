/**
 * The import run behind "Auswerten" / "Alle auswerten" (spec 2026-11-30-mail-import-results):
 * downloads the scan candidates it was given, evaluates every mail into a stored result, and
 * counts progress in mails. The run is a row as well as a job, so its progress survives the
 * job registry's hour and a restart (an interrupted run reads `failed` / `interrupted`).
 */
import { prisma } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import logger from "../../../utils/logger";
import { getJob, startJob } from "../../jobs/jobRegistry";
import { classifyImapError } from "../errors";
import { imapFetcher, type MailFetcher } from "../mailFetcher";
import { guardedConnection, isServiceOff, reportedKind } from "../runSource";
import { importOne, type CandidateRow, type SourceRow } from "../candidates";
import { evaluateMessage, recordCandidateFailure } from "./evaluate";
import { errorForLog } from "../../../utils/logging/errorForLog";

export interface RunRequest {
  mailIds?: string[];
  candidateIds?: string[];
  all?: boolean;
  /** Read the kept originals again (the retry action). */
  reparse?: boolean;
}

export interface RunView {
  jobId: string;
  status: "running" | "succeeded" | "failed";
  done: number;
  total: number;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}

/** Inbox mails "Alle auswerten" reads: open, not dismissed, not a rejection. */
const OPEN_MAIL_STATUSES = ["proposed", "nothing", "failed"];

/** Which account runs an import right now — checked and set in one synchronous step. */
const running = new Map<string, string>();

export function clearRunLocks(): void {
  running.clear();
}

/**
 * Mails "Alle auswerten" would read that have no result yet — open or resolved alike: the inbox
 * mails it takes and the scan candidates it downloads, each without a stored result. The button
 * counts this, so a mail already evaluated (or resolved) is never counted again.
 */
export async function countUnevaluated(userId: string): Promise<number> {
  const [mails, candidates] = await Promise.all([
    prisma.mailIntakeMessage.count({
      where: {
        userId,
        dismissedAt: null,
        status: { in: OPEN_MAIL_STATUSES },
        importResult: { is: null },
      },
    }),
    prisma.mailIntakeCandidate.count({
      where: { userId, status: { in: ["open", "failed"] }, importResult: { is: null } },
    }),
  ]);
  return mails + candidates;
}

/**
 * "Alle auswerten" reads the mails without a result first, then evaluated ones up to the cap:
 * otherwise 500 old results would fill every run and a new mail would never be read.
 */
async function unevaluatedFirst<T>(
  find: (extra: object, take: number) => Promise<T[]>
): Promise<T[]> {
  const fresh = await find({ importResult: { is: null } }, TARGET_CAP);
  if (fresh.length >= TARGET_CAP) return fresh;
  return [...fresh, ...(await find({ importResult: { isNot: null } }, TARGET_CAP - fresh.length))];
}

const TARGET_CAP = 500;

async function resolveTargets(userId: string, request: RunRequest) {
  const mails = request.all
    ? await unevaluatedFirst((extra, take) =>
        prisma.mailIntakeMessage.findMany({
          where: { userId, dismissedAt: null, status: { in: OPEN_MAIL_STATUSES }, ...extra },
          select: { id: true },
          orderBy: { createdAt: "asc" },
          take,
        })
      )
    : await prisma.mailIntakeMessage.findMany({
        where: { userId, id: { in: request.mailIds ?? [] }, status: { not: "rejected" } },
        select: { id: true },
        orderBy: { createdAt: "asc" },
        take: TARGET_CAP,
      });
  const candidates = request.all
    ? await unevaluatedFirst((extra, take) =>
        prisma.mailIntakeCandidate.findMany({
          where: { userId, status: { in: ["open", "failed"] }, ...extra },
          orderBy: { uid: "asc" },
          take,
        })
      )
    : await prisma.mailIntakeCandidate.findMany({
        where: {
          userId,
          id: { in: request.candidateIds ?? [] },
          status: { in: ["open", "failed", "excluded", "imported"] },
        },
        orderBy: { uid: "asc" },
        take: TARGET_CAP,
      });
  return { mailIds: mails.map((m) => m.id), candidates };
}

export async function startResultsRun(
  userId: string,
  request: RunRequest,
  fetcher: MailFetcher = imapFetcher
): Promise<{ jobId: string; total: number }> {
  const busy = running.get(userId);
  if (busy)
    throw new AppError("An import is running", 409, "MAIL_IMPORT_RUNNING", undefined, {
      jobId: busy,
    });
  const { mailIds, candidates } = await resolveTargets(userId, request);
  let source: SourceRow | null = null;
  if (candidates.length > 0) {
    source = await prisma.mailIntakeSource.findUnique({ where: { userId } });
    if (!source) throw new AppError("No mailbox is set up", 404, "MAIL_SOURCE_NOT_FOUND");
    if (await isServiceOff(source)) {
      throw new AppError("Mail intake is switched off for this account", 409, "MAIL_INTAKE_OFF");
    }
  }
  const total = mailIds.length + candidates.length;
  if (total === 0) {
    throw new AppError("Nothing to evaluate", 404, "MAIL_RESULT_NOTHING_TO_DO");
  }
  // Re-checked after the awaits: two requests may both have passed the first look.
  const again = running.get(userId);
  if (again)
    throw new AppError("An import is running", 409, "MAIL_IMPORT_RUNNING", undefined, {
      jobId: again,
    });

  let ready!: () => void;
  const rowWritten = new Promise<void>((resolve) => (ready = resolve));
  const job = startJob("mailIntake.results", userId, async (report) => {
    await rowWritten;
    try {
      await work(userId, job.id, mailIds, candidates, source, fetcher, report, !!request.reparse);
      await finish(job.id, "succeeded", null);
      return { total };
    } catch (error) {
      await finish(job.id, "failed", error instanceof AppError ? error.message : "failed");
      throw error;
    } finally {
      running.delete(userId);
    }
  });
  running.set(userId, job.id);
  try {
    await prisma.mailImportRun.create({ data: { id: job.id, userId, total } });
  } finally {
    ready();
  }
  return { jobId: job.id, total };
}

async function finish(id: string, status: "succeeded" | "failed", error: string | null) {
  await prisma.mailImportRun.update({
    where: { id },
    data: { status, error, finishedAt: new Date() },
  });
}

async function work(
  userId: string,
  runId: string,
  mailIds: string[],
  candidates: CandidateRow[],
  source: SourceRow | null,
  fetcher: MailFetcher,
  report: (done: number, total: number) => void,
  reparse: boolean
): Promise<void> {
  const total = mailIds.length + candidates.length;
  let done = 0;
  const step = async () => {
    done += 1;
    report(done, total);
    await prisma.mailImportRun.update({ where: { id: runId }, data: { done } });
  };
  for (const id of mailIds) {
    try {
      await evaluateMessage(userId, id, { runId, reparse });
    } catch (error) {
      await recordEvaluationFailure(userId, runId, id, error);
    }
    await step();
  }
  if (candidates.length === 0 || !source) return;
  try {
    await fetcher.withFolder(await guardedConnection(source), async (session) => {
      for (const row of candidates) {
        await importCandidate(userId, runId, source, session, row);
        await step();
      }
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    const kind = reportedKind(source, classifyImapError(error));
    logger.warn({ operation: "mail_import_results_source_failed", kind });
    throw new AppError(kind, 502);
  }
}

async function importCandidate(
  userId: string,
  runId: string,
  source: SourceRow,
  session: Parameters<Parameters<MailFetcher["withFolder"]>[1]>[0],
  row: CandidateRow
): Promise<void> {
  // An already imported candidate is evaluated from the mail it became.
  const outcome = row.status === "imported" ? "imported" : await importOne(source, session, row);
  const message = await prisma.mailIntakeMessage.findFirst({
    where: { sourceId: source.id, userId, uid: row.uid },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!message) {
    const fresh = await prisma.mailIntakeCandidate.findUnique({ where: { id: row.id } });
    await recordCandidateFailure(
      userId,
      row.id,
      runId,
      outcome === "failed" ? (fresh?.reason ?? "mail_gone") : "mail_gone"
    );
    return;
  }
  // A failure row for the candidate gives way to the mail's own result.
  await prisma.mailImportResult.deleteMany({
    where: { candidateId: row.id, messageId: null },
  });
  try {
    await evaluateMessage(userId, message.id, { runId, candidateId: row.id });
  } catch (error) {
    await recordEvaluationFailure(userId, runId, message.id, error);
  }
}

/** The stored run, with a run the process lost on a restart reported as interrupted. */
export async function getRun(userId: string, runId: string): Promise<RunView | null> {
  let run = await prisma.mailImportRun.findFirst({ where: { id: runId, userId } });
  if (!run) return null;
  if (run.status === "running" && !getJob(run.id, userId)) {
    run = await prisma.mailImportRun.update({
      where: { id: run.id },
      data: { status: "failed", error: "interrupted", finishedAt: new Date() },
    });
  }
  return {
    jobId: run.id,
    status: run.status as RunView["status"],
    done: run.done,
    total: run.total,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    error: run.error,
  };
}

/** A mail the evaluation broke on still gets a result: an error the user sees and can retry. */
async function recordEvaluationFailure(
  userId: string,
  runId: string,
  messageId: string,
  error: unknown
): Promise<void> {
  logger.warn({ operation: "mail_import_result_failed", err: errorForLog(error) });
  const data = {
    userId,
    runId,
    state: "error",
    errorCode: "evaluation_failed",
    errorRetryable: true,
    evaluatedAt: new Date(),
  };
  // A resolved result is the user's decision and keeps it (and its undo).
  const { count } = await prisma.mailImportResult.updateMany({
    where: { messageId, resolution: null },
    data,
  });
  if (count > 0) return;
  if (await prisma.mailImportResult.findUnique({ where: { messageId }, select: { id: true } })) {
    return;
  }
  await prisma.mailImportResult.create({ data: { ...data, messageId } });
}
