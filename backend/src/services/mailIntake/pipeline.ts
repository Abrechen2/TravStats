/**
 * One fetched mail → a stored Document and an inbox proposal (spec §4).
 *
 * The raw mail is kept as a Document BEFORE it is parsed, so a parser failure
 * leaves the original behind with a retry button instead of a mail that exists
 * nowhere. Nothing here creates an entry: a proposal becomes one only when the
 * user confirms it (decision 2).
 */
import { Prisma } from "../../prisma";
import { prisma } from "../../db";
import { extractEmailFromFile } from "../emailExtractor";
import { parseDocument, type ParsedDocumentBody } from "../parsing/parseDocument";
import { createDocument } from "../documents/documentService";
import { exceededLimit } from "../documents/documentFormats";
import { AppError } from "../../middleware/errorHandler";
import logger from "../../utils/logger";
import { filterConnectionAllowed } from "../externalServices/policy";
import { MAIL_INTAKE_SERVICE_ID, PARSE_TIMEOUT_MS } from "./constants";
import type { MessageReason } from "./errors";
import { tokensIn, userIdForToken } from "./addressToken";
import { readHeaders, type MailHeaders } from "./mailHeaders";
import { explicitTargetOf } from "./prefilter";
import { judgeMail, type Judgement } from "./classify/judge";
import { CLASSIFIER_VERSION } from "./classify/classifier";
import { recordExcludedCandidate } from "./excludedCandidate";
import { errorForLog } from "../../utils/logging/errorForLog";

export type MessageStatus =
  "proposed" | "duplicate" | "nothing" | "rejected" | "failed" | "skipped" | "excluded";

export interface SourceRef {
  id: string;
  userId: string | null;
  kind: string;
  authservId?: string | null;
  /** The source's booking-sender list: its domains count as transactional senders. */
  senderDomains?: readonly string[];
  removedSenderDomains?: readonly string[];
  /** "Nie Newsletter" (default on): a mail classified as an advert is excluded outright. */
  neverNewsletters?: boolean;
}

export interface ProcessOptions {
  /** The user asked for exactly this mail ("Importieren", "doch importieren"): no exclusion. */
  force?: boolean;
}

export interface MailInput {
  uid: number;
  uidValidity: string;
  raw: Buffer;
  internalDate: Date | null;
}

export interface MailOutcome {
  status: MessageStatus;
  reason: MessageReason | null;
}

/** How many entries a parse found, per domain. Exported for tests. */
export function countFound(body: ParsedDocumentBody): number {
  switch (body.domain) {
    case "flight":
      return body.flights.length;
    case "cruise":
      return body.cruises.length;
    case "rail":
      return body.bookings.length;
    case "package":
      return body.package ? 1 : 0;
    case "bus":
    case "ferry":
      return body.tickets.length;
    default:
      return body.candidates.length;
  }
}

function syntheticMessageId(input: MailInput): string {
  return `uid:${input.uidValidity}:${input.uid}`;
}

function fileNameFor(subject: string | null): string {
  const base = (subject ?? "mail")
    .replace(/[^\p{L}\p{N}._ -]+/gu, " ")
    .trim()
    .slice(0, 80);
  return `${base || "mail"}.eml`;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("parser timeout")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

interface Recorded {
  status: MessageStatus;
  reason?: MessageReason | null;
  userId: string | null;
  documentId?: string | null;
  domain?: string | null;
  summary?: Prisma.InputJsonValue;
  judgement?: Judgement | null;
}

async function record(
  source: SourceRef,
  input: MailInput,
  headers: MailHeaders | null,
  messageId: string,
  result: Recorded
): Promise<MailOutcome> {
  const data = {
    uid: input.uid,
    receivedAt: headers?.sentAt ?? input.internalDate,
    fromAddress: headers?.from ?? null,
    subject: headers?.subject ?? null,
    documentId: result.documentId ?? null,
    status: result.status,
    reason: result.reason ?? null,
    domain: result.domain ?? null,
    summary: result.summary ?? Prisma.JsonNull,
    authResult: headers?.dmarc ?? null,
    dismissedAt: null,
    excludedFrom: null,
    ...(result.judgement
      ? {
          mailClass: result.judgement.classification.mailClass,
          classReason: result.judgement.decision.reason,
          classifierVersion: CLASSIFIER_VERSION,
        }
      : {}),
  };
  // The key is (source, Message-ID, user): the same forwarded mail reaching two
  // accounts is two mails, and a rejected one that arrives again (the sender has
  // been allowed since) replaces its rejection instead of being swallowed by it.
  const existing = await prisma.mailIntakeMessage.findFirst({
    where: { sourceId: source.id, messageId, userId: result.userId },
    select: { id: true },
  });
  if (existing) {
    await prisma.mailIntakeMessage.update({ where: { id: existing.id }, data });
  } else {
    await prisma.mailIntakeMessage.create({
      data: { ...data, sourceId: source.id, userId: result.userId, messageId },
    });
  }
  return { status: result.status, reason: result.reason ?? null };
}

/** Who a mail belongs to and whether they may receive it; a rejection says why. */
async function authorise(
  source: SourceRef,
  headers: MailHeaders
): Promise<{ userId: string } | { userId: string | null; reason: MessageReason }> {
  if (source.kind === "imap_folder" && source.userId) return { userId: source.userId };

  let userId: string | null = null;
  for (const token of tokensIn(headers.recipientValues)) {
    userId = await userIdForToken(token);
    if (userId) break;
  }
  if (!userId) return { userId: null, reason: "unknown_token" };

  if ((await filterConnectionAllowed(MAIL_INTAKE_SERVICE_ID, [userId])).length === 0) {
    return { userId, reason: "service_off" };
  }
  // Only the From address DMARC vouched for may authorise. Sender, Return-Path and
  // X-Original-Sender are written by whoever sends the mail and prove nothing.
  if (!headers.from) return { userId, reason: "from_invalid" };
  const allowed = headers.from
    ? await prisma.mailIntakeSender.findFirst({
        where: { userId, address: headers.from },
        select: { id: true },
      })
    : null;
  if (!allowed) return { userId, reason: "sender_not_allowed" };
  if (headers.dmarc === "fail") return { userId, reason: "dmarc_failed" };
  if (headers.dmarc !== "pass") return { userId, reason: "dmarc_unverified" };
  return { userId };
}

function failureReason(error: unknown): MessageReason {
  const text = error instanceof Error ? error.message : "";
  return /timeout|timed out|abort|etimedout/i.test(text) ? "parser_timeout" : "parse_failed";
}

export async function processMail(
  source: SourceRef,
  input: MailInput,
  options: ProcessOptions = {}
): Promise<MailOutcome> {
  let headers: MailHeaders;
  try {
    headers = readHeaders(input.raw, source.authservId ?? null);
  } catch (error) {
    logger.warn({ operation: "mail_intake_unreadable", uid: input.uid, err: errorForLog(error) });
    return record(source, input, null, syntheticMessageId(input), {
      status: "failed",
      reason: "unreadable_mail",
      userId: source.userId,
    });
  }
  const messageId = headers.messageId ?? syntheticMessageId(input);

  const verdict = await authorise(source, headers);
  const seen = await prisma.mailIntakeMessage.findFirst({
    where: { sourceId: source.id, messageId, userId: verdict.userId },
    select: { status: true },
  });
  // A mail already taken is skipped. A mail that was only REJECTED is judged again:
  // the sender may have been allowed since, and a forward that keeps its Message-ID
  // must not be silenced by its own earlier rejection. An EXCLUDED one is read again when the
  // user asks for exactly it.
  const again = seen?.status === "rejected" || (seen?.status === "excluded" && options.force);
  if (seen && (!again || "reason" in verdict)) {
    return { status: "skipped", reason: null };
  }
  if ("reason" in verdict) {
    // Rejected mail is logged and never parsed or stored (spec §4/§5).
    return record(source, input, headers, messageId, {
      status: "rejected",
      reason: verdict.reason,
      userId: verdict.userId,
    });
  }
  const userId = verdict.userId;

  if (exceededLimit("eml", input.raw.length) !== null) {
    return record(source, input, headers, messageId, {
      status: "failed",
      reason: "mail_too_large",
      userId,
    });
  }

  // The classifier decides before anything is kept from a private folder: a mail that is not
  // a booking leaves a header-only row in the excluded list ("doch importieren" downloads it
  // again), never a stored copy. A forward to the instance mailbox was sent on purpose and is
  // kept, so "doch importieren" can read it from the document.
  const judgement = options.force ? null : await judgeMail(source, userId, headers, input.raw);
  const excluded = judgement?.decision.action === "exclude";
  if (excluded && source.kind === "imap_folder") {
    await recordExcludedCandidate({
      sourceId: source.id,
      userId,
      uidValidity: input.uidValidity,
      uid: input.uid,
      messageId: headers.messageId,
      receivedAt: headers.sentAt ?? input.internalDate,
      from: headers.from,
      subject: headers.subject,
      mailClass: judgement!.classification.mailClass,
      reason: judgement!.decision.reason,
    });
    return record(source, input, headers, messageId, {
      status: "excluded",
      reason: null,
      userId,
      judgement,
    });
  }

  let documentId: string;
  let created: boolean;
  try {
    const kept = await createDocument({
      userId,
      buffer: input.raw,
      originalName: fileNameFor(headers.subject),
      declaredFormat: "eml",
      source: "mail",
    });
    documentId = kept.document.id;
    created = kept.created;
  } catch (error) {
    logger.warn({
      operation: "mail_intake_document_not_kept",
      status: error instanceof AppError ? error.statusCode : undefined,
    });
    return record(source, input, headers, messageId, {
      status: "failed",
      reason:
        error instanceof AppError && error.statusCode === 413
          ? "mail_too_large"
          : "document_not_kept",
      userId,
    });
  }
  const prior = created
    ? null
    : await prisma.mailIntakeMessage.findFirst({
        where: { documentId, userId },
        select: { id: true },
      });
  // Same bytes already kept AND already recorded: a duplicate. Kept but never recorded
  // (a crash between the two) is parsed now, not hidden behind a "duplicate".
  if (prior) {
    return record(source, input, headers, messageId, {
      status: "duplicate",
      userId,
      documentId,
    });
  }
  if (excluded) {
    return record(source, input, headers, messageId, {
      status: "excluded",
      userId,
      documentId,
      judgement,
    });
  }
  if (judgement?.decision.action === "attach" && judgement.entry) {
    // Never linked on its own: a linked document reaches shared trips, and a sender can be
    // forged. The mail waits in the excluded list as an attach suggestion the user confirms;
    // an authenticated (DMARC pass) booking or allowed sender is marked trusted, nothing more.
    return record(source, input, headers, messageId, {
      status: "excluded",
      userId,
      documentId,
      summary: { attachTo: judgement.entry } as unknown as Prisma.InputJsonValue,
      judgement: {
        ...judgement,
        decision: {
          action: "attach",
          reason: judgement.trusted ? "attach_trusted" : "attach_suggested",
        },
      },
    });
  }
  return parseKept(source, input, headers, messageId, userId, documentId, judgement);
}

/** Parses the kept mail and records the proposal. Also the retry path. */
export async function parseKept(
  source: SourceRef,
  input: MailInput,
  headers: MailHeaders,
  messageId: string,
  userId: string,
  documentId: string,
  judgement: Judgement | null = null
): Promise<MailOutcome> {
  const outcome = await classifyKept(
    userId,
    input.raw,
    headers.sentAt ?? input.internalDate,
    documentId
  );
  // A change or cancellation of a matched booking is an UPDATE proposal: the card names the
  // entry it belongs to, and nothing new is created from it on its own.
  const update =
    judgement?.decision.action === "propose_update" &&
    judgement.entry &&
    outcome.status === "proposed"
      ? {
          summary: {
            ...((outcome.summary as Record<string, unknown> | undefined) ?? {}),
            intent:
              judgement.classification.mailClass === "booking_cancellation"
                ? "cancellation"
                : "change",
            entry: {
              type: judgement.entry.type,
              id: judgement.entry.id,
              ...(judgement.entry.parentId ? { parentId: judgement.entry.parentId } : {}),
            },
          } as Prisma.InputJsonValue,
        }
      : {};
  return record(source, input, headers, messageId, {
    userId,
    documentId,
    ...outcome,
    ...update,
    judgement,
  });
}

export interface Classified {
  status: MessageStatus;
  reason: MessageReason | null;
  domain: string | null;
  summary?: Prisma.InputJsonValue;
}

export async function classifyKept(
  userId: string,
  raw: Buffer,
  referenceDate: Date | null,
  documentId: string
): Promise<Classified> {
  try {
    const extracted = extractEmailFromFile(raw, "mail.eml");
    const result = await withTimeout(
      parseDocument({
        text: extracted.text,
        subject: extracted.subject || undefined,
        ...(extracted.html ? { html: extracted.html } : {}),
        ...(extracted.attachments ? { attachments: extracted.attachments } : {}),
        ...(extracted.from ? { from: extracted.from } : {}),
        ...(extracted.sentAt ? { sentAt: extracted.sentAt } : {}),
        domain: explicitTargetOf(extracted.from ?? null) ?? "auto",
        source: "email",
        userId,
        ...(referenceDate ? { referenceDate } : {}),
      }),
      PARSE_TIMEOUT_MS
    );
    await prisma.document.update({
      where: { id: documentId },
      data: {
        parsedDomain: result.domain,
        parsedPayload: result.body as unknown as Prisma.InputJsonValue,
      },
    });
    const found = countFound(result.body);
    if (found === 0) {
      return {
        status: "nothing",
        reason: result.body.llmDisabledByAdmin ? "llm_not_allowed" : "nothing_found",
        domain: result.domain,
      };
    }
    return {
      status: "proposed",
      reason: null,
      domain: result.domain,
      summary: { found } as Prisma.InputJsonValue,
    };
  } catch (error) {
    logger.warn({ operation: "mail_intake_parse_failed", err: errorForLog(error) });
    return { status: "failed", reason: failureReason(error), domain: null };
  }
}
