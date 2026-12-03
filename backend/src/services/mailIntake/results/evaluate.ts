/**
 * One mail → one stored result (spec 2026-11-30-mail-import-results). The mail is already the
 * intake's (a `MailIntakeMessage` with its kept original); this reads what the parser found,
 * matches it against the account and decides the state.
 *
 * Auto-attach (the one write the evaluator makes) files the original with an entry only on an
 * EXACT match — booking reference AND start day — of a mail from the account's own mailbox,
 * with the account's `mailAutoAttachExact` on. It adds the document and nothing else, and the
 * result carries an undo token. Everything else waits for the user, as the security review
 * that made mail attach suggestion-only required (`classify/decide.ts`).
 */
import { randomUUID } from "crypto";

import { prisma } from "../../../db";
import { Prisma, type MailImportResult } from "../../../prisma";
import logger from "../../../utils/logger";
import { addLinks } from "../../documents/documentEntryLinks";
import type { EntryType } from "../../documents/documentFormats";
import { LINK_TARGETS } from "../../documents/documentLinks";
import { readKept } from "../keptOriginal";
import { readHeaders } from "../mailHeaders";
import { classifyKept } from "../pipeline";
import { judgeMail } from "../classify/judge";
import { extractFacts, type Extracted } from "./extract";
import { findCandidates, findExisting, suggestTrips, type EntryHit } from "./match";
import { buildChange } from "./change";
import { passesAutoAttachGuards } from "./autoAttachGuards";
import { changeDatesImplausible } from "./datePlausibility";
import type { ResultState } from "./view";
import { errorForLog } from "../../../utils/logging/errorForLog";

const RETRYABLE = new Set(["parse_failed", "parser_timeout"]);

type Json = Prisma.InputJsonValue;
const json = (value: unknown): Json => value as unknown as Json;

export async function autoAttachEnabled(userId: string): Promise<boolean> {
  const settings = await prisma.userSettings.findUnique({
    where: { userId },
    select: { data: true },
  });
  const data = (settings?.data ?? {}) as { mailAutoAttachExact?: unknown };
  return data.mailAutoAttachExact !== false;
}

/** Whether the document is already filed with the entry. */
export async function isLinked(documentId: string, entry: { type: string; id: string }) {
  const target = LINK_TARGETS[entry.type as EntryType];
  if (!target) return false;
  const link = await prisma.documentLink.findFirst({
    where: { documentId, [target.column]: entry.id },
    select: { id: true },
  });
  return !!link;
}

type Message = NonNullable<Awaited<ReturnType<typeof loadMessage>>>;

function loadMessage(userId: string, id: string) {
  return prisma.mailIntakeMessage.findFirst({
    where: { id, userId },
    include: {
      document: { select: { id: true, parsedPayload: true } },
      source: true,
    },
  });
}

/** Reads the kept original again when the parser never read it (an excluded mail) or on retry. */
async function ensureParsed(userId: string, message: Message, reparse: boolean): Promise<Message> {
  const needs =
    !!message.documentId &&
    (reparse ||
      (message.document?.parsedPayload == null &&
        ["excluded", "failed", "nothing"].includes(message.status)));
  if (!needs) return message;
  try {
    const raw = await readKept(userId, message.documentId!);
    const outcome = await classifyKept(userId, raw, message.receivedAt, message.documentId!);
    await prisma.mailIntakeMessage.update({
      where: { id: message.id },
      data: {
        status: outcome.status,
        reason: outcome.reason,
        domain: outcome.domain,
        ...(outcome.summary ? { summary: outcome.summary } : {}),
      },
    });
  } catch (error) {
    logger.warn({ operation: "mail_import_result_reparse_failed", err: errorForLog(error) });
    await prisma.mailIntakeMessage.update({
      where: { id: message.id },
      data: { status: "failed", reason: "document_not_kept" },
    });
  }
  return (await loadMessage(userId, message.id))!;
}

/** The class the live intake gave the mail, or — for a forced import that skipped it — now. */
async function intentOf(
  userId: string,
  message: Message
): Promise<"change" | "cancellation" | null> {
  const fromSummary = (message.summary as { intent?: unknown } | null)?.intent;
  if (fromSummary === "change" || fromSummary === "cancellation") return fromSummary;
  let mailClass = message.mailClass;
  if (!mailClass && message.documentId) {
    try {
      const raw = await readKept(userId, message.documentId);
      const headers = readHeaders(raw, message.source.authservId);
      mailClass = (await judgeMail(message.source, userId, headers, raw)).classification.mailClass;
    } catch (error) {
      logger.warn({ operation: "mail_import_result_classify_failed", err: errorForLog(error) });
    }
  }
  if (mailClass === "booking_cancellation") return "cancellation";
  if (mailClass === "booking_change") return "change";
  return null;
}

interface Decided {
  state: ResultState;
  existing: EntryHit | null;
  exact: boolean;
  candidates: Awaited<ReturnType<typeof findCandidates>>;
  change: Awaited<ReturnType<typeof buildChange>> | null;
}

async function decide(userId: string, message: Message, facts: Extracted): Promise<Decided> {
  const none = { existing: null, exact: false, candidates: [], change: null };
  if (message.status === "failed") return { state: "error", ...none };
  if (message.status === "nothing" || !facts.kind) return { state: "nothingFound", ...none };
  const intent = await intentOf(userId, message);
  const match = await findExisting(userId, facts);
  if (match && intent === "change") {
    const doubt = changeDatesImplausible({
      mailed: facts.startDate,
      stored: match.startDay,
      receivedAt: message.receivedAt,
    });
    if (doubt) {
      // Unclear reading: the entry is offered, nothing is proposed against it.
      return {
        state: "ambiguous",
        existing: null,
        exact: false,
        candidates: [{ ...match.entry, reason: doubt }],
        change: null,
      };
    }
  }
  if (match && intent) {
    return {
      state: intent === "cancellation" ? "cancellation" : "update",
      existing: match.entry,
      exact: match.exact,
      candidates: [],
      change: await buildChange(userId, intent, match.entry, message.document?.parsedPayload),
    };
  }
  if (match) {
    const linked = message.documentId ? await isLinked(message.documentId, match.entry) : false;
    return {
      state: linked ? "recorded" : "documentMissing",
      existing: match.entry,
      exact: match.exact,
      candidates: [],
      change: null,
    };
  }
  const candidates = await findCandidates(userId, facts);
  return { state: candidates.length > 0 ? "ambiguous" : "new", ...none, candidates };
}

export interface EvaluateOptions {
  runId?: string | null;
  candidateId?: string | null;
  /** Read the kept original again (the retry action). */
  reparse?: boolean;
}

export async function evaluateMessage(
  userId: string,
  messageId: string,
  options: EvaluateOptions = {}
): Promise<MailImportResult> {
  const prior = await prisma.mailIntakeMessage.findFirst({ where: { id: messageId, userId } });
  if (!prior) throw new Error("mail import result: message not found");
  const existingRow = await prisma.mailImportResult.findUnique({ where: { messageId } });
  // A resolved result is the user's decision: a later run reports it, it does not reopen it.
  if (existingRow?.resolution && !options.reparse) {
    return prisma.mailImportResult.update({
      where: { id: existingRow.id },
      data: { runId: options.runId ?? existingRow.runId, evaluatedAt: new Date() },
    });
  }
  const message = await ensureParsed(
    userId,
    (await loadMessage(userId, messageId))!,
    !!options.reparse
  );
  const facts = extractFacts(message.document?.parsedPayload);
  const decided = await decide(userId, message, facts);
  const trips = decided.state === "error" ? [] : await suggestTrips(userId, facts);
  const code = decided.state === "error" ? (message.reason ?? "parse_failed") : null;
  const data = {
    userId,
    runId: options.runId ?? existingRow?.runId ?? null,
    candidateId: options.candidateId ?? existingRow?.candidateId ?? null,
    state: decided.state,
    kind: facts.kind,
    provider: facts.provider,
    startDate: facts.startDate,
    endDate: facts.endDate,
    label: facts.label,
    bookingReference: facts.bookingReference,
    existingEntry: decided.existing ? json(decided.existing) : Prisma.JsonNull,
    candidates: json(decided.candidates),
    suggestedTrips: json(trips),
    change: decided.change ? json(decided.change) : Prisma.JsonNull,
    errorCode: code,
    errorRetryable: !!code && RETRYABLE.has(code) && !!message.documentId,
    documentId: message.documentId,
    resolution: null,
    resolvedAt: null,
    resolvedEntry: Prisma.JsonNull,
    auto: false,
    dismissReason: null,
    undoToken: null,
    undoData: Prisma.JsonNull,
    evaluatedAt: new Date(),
  };
  const row = existingRow
    ? await prisma.mailImportResult.update({ where: { id: existingRow.id }, data })
    : await prisma.mailImportResult.create({ data: { ...data, messageId } });
  return maybeAutoAttach(userId, row, message, decided);
}

async function maybeAutoAttach(
  userId: string,
  row: MailImportResult,
  message: Message,
  decided: Decided
): Promise<MailImportResult> {
  const ownSource = message.source.kind === "imap_folder" && message.source.userId === userId;
  if (
    row.state !== "documentMissing" ||
    !decided.exact ||
    !decided.existing ||
    !row.documentId ||
    !ownSource ||
    !(await autoAttachEnabled(userId))
  ) {
    return row;
  }
  const entry = { type: decided.existing.type as EntryType, id: decided.existing.id };
  // Authenticated known provider, no blocked or excluded sender, no shared entry or trip.
  if (!(await passesAutoAttachGuards(userId, message, entry))) return row;
  try {
    await addLinks(userId, row.documentId, [{ entry, provenance: "parser" }]);
  } catch (error) {
    // An auto-attach that fails leaves the result open for the user: it never pretends.
    logger.warn({ operation: "mail_import_auto_attach_failed", err: errorForLog(error) });
    return row;
  }
  return prisma.mailImportResult.update({
    where: { id: row.id },
    data: {
      state: "recorded",
      resolution: "attach",
      resolvedAt: new Date(),
      resolvedEntry: json(decided.existing),
      auto: true,
      undoToken: randomUUID(),
      undoData: json({ kind: "unlink", entry, previousState: "documentMissing" }),
    },
  });
}

/** A candidate the run could not download: a result of its own, tied to the candidate. */
export async function recordCandidateFailure(
  userId: string,
  candidateId: string,
  runId: string,
  code: string
): Promise<MailImportResult> {
  const data = {
    userId,
    runId,
    state: "error",
    errorCode: code,
    errorRetryable: false,
    evaluatedAt: new Date(),
  };
  return prisma.mailImportResult.upsert({
    where: { candidateId },
    update: data,
    create: { ...data, candidateId },
  });
}
