/**
 * The excluded list: mails from booking senders that the classifier kept out of the proposals
 * (newsletter, review request, Meldeschein, loyalty statement, …), each with its class and
 * reason, so nothing disappears silently. One tap gives "doch importieren" or "Absender
 * sperren"; nothing here is ever deleted.
 *
 * Two kinds of row: a header-only candidate from a private folder (the mail itself is
 * downloaded again only on import), and a kept mail (`MailIntakeMessage` with its document) —
 * a forward to the instance mailbox, or a proposal the startup re-classification moved here.
 */
import { prisma } from "../../db";
import { AppError } from "../../middleware/errorHandler";
import { addRule, type Rule } from "./classify/rules";
import { startImport } from "./candidates";
import { addLinks } from "../documents/documentEntryLinks";
import type { EntryRef } from "../documents/documentLinks";
import type { MailFetcher } from "./mailFetcher";
import { readKept } from "./keptOriginal";
import { classifyKept } from "./pipeline";
import type { MailClass } from "./classify/cues";

export interface ExcludedView {
  id: string;
  kind: "candidate" | "message";
  receivedAt: string | null;
  from: string | null;
  subject: string | null;
  mailClass: MailClass | null;
  reason: string | null;
  documentId: string | null;
  /** The matched entry an attach suggestion would link the mail to (the user confirms). */
  attachTo: EntryRef | null;
}

function attachTargetOf(summary: unknown): EntryRef | null {
  const target = (summary as { attachTo?: { type?: unknown; id?: unknown } } | null)?.attachTo;
  return target && typeof target.type === "string" && typeof target.id === "string"
    ? ({ type: target.type, id: target.id } as EntryRef)
    : null;
}

const LIST_LIMIT = 500;
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export async function listExcluded(userId: string): Promise<{ items: ExcludedView[] }> {
  const [candidates, messages] = await Promise.all([
    prisma.mailIntakeCandidate.findMany({
      where: { userId, status: "excluded" },
      orderBy: [{ receivedAt: "desc" }, { uid: "desc" }],
      take: LIST_LIMIT,
    }),
    // A private folder's excluded mail has no document: its candidate row stands for it.
    prisma.mailIntakeMessage.findMany({
      // An attached mail is done: it lives on its entry now.
      where: {
        userId,
        status: "excluded",
        dismissedAt: null,
        documentId: { not: null },
        NOT: { classReason: "attached" },
      },
      orderBy: { receivedAt: "desc" },
      take: LIST_LIMIT,
    }),
  ]);
  const items: ExcludedView[] = [
    ...candidates.map((r) => ({
      id: r.id,
      kind: "candidate" as const,
      receivedAt: iso(r.receivedAt),
      from: r.fromAddress,
      subject: r.subject,
      mailClass: r.mailClass as MailClass | null,
      reason: r.classReason,
      documentId: null,
      attachTo: null,
    })),
    ...messages.map((r) => ({
      id: r.id,
      kind: "message" as const,
      receivedAt: iso(r.receivedAt),
      from: r.fromAddress,
      subject: r.subject,
      mailClass: r.mailClass as MailClass | null,
      reason: r.classReason,
      documentId: r.documentId,
      attachTo: r.classReason === "attached" ? null : attachTargetOf(r.summary),
    })),
  ];
  items.sort((a, b) => (b.receivedAt ?? "").localeCompare(a.receivedAt ?? ""));
  return { items: items.slice(0, LIST_LIMIT) };
}

/**
 * "Doch importieren". A header-only mail is downloaded and read as a job (the user asked for
 * exactly it, so no exclusion applies); a kept one returns to the status it was moved from, or
 * is read from its original.
 */
export async function restoreExcluded(
  userId: string,
  kind: "candidate" | "message",
  id: string,
  fetcher?: MailFetcher
): Promise<{ jobId: string | null; status: string | null }> {
  if (kind === "candidate") {
    const job = await startImport(userId, [id], fetcher, { includeExcluded: true });
    return { jobId: job.id, status: null };
  }
  const row = await prisma.mailIntakeMessage.findFirst({
    where: { id, userId, status: "excluded" },
  });
  if (!row) throw new AppError("No such mail", 404, "MAIL_MESSAGE_NOT_FOUND");
  if (row.excludedFrom) {
    await prisma.mailIntakeMessage.update({
      where: { id },
      data: { status: row.excludedFrom, excludedFrom: null, classReason: "restored" },
    });
    return { jobId: null, status: row.excludedFrom };
  }
  if (!row.documentId) throw new AppError("The kept original is gone", 409, "MAIL_DOCUMENT_GONE");
  const raw = await readKept(userId, row.documentId);
  const outcome = await classifyKept(userId, raw, row.receivedAt, row.documentId);
  await prisma.mailIntakeMessage.update({
    where: { id },
    data: {
      status: outcome.status,
      reason: outcome.reason,
      domain: outcome.domain,
      summary: outcome.summary ?? undefined,
      classReason: "restored",
      dismissedAt: null,
    },
  });
  return { jobId: null, status: outcome.status };
}

/**
 * "Anhängen": the user confirms an attach suggestion, and only now is the mail linked to the
 * matched entry — so only now can it reach a shared trip (a sender may be forged).
 */
export async function acceptAttach(userId: string, id: string): Promise<void> {
  const row = await prisma.mailIntakeMessage.findFirst({
    where: { id, userId, status: "excluded" },
  });
  const target = row ? attachTargetOf(row.summary) : null;
  if (!row || !target || row.classReason === "attached") {
    throw new AppError("No such suggestion", 404, "MAIL_MESSAGE_NOT_FOUND");
  }
  if (!row.documentId) throw new AppError("The kept original is gone", 409, "MAIL_DOCUMENT_GONE");
  try {
    await addLinks(userId, row.documentId, [{ entry: target }]);
  } catch (error) {
    if (!(error instanceof AppError && error.code === "DOCUMENT_LINK_EXISTS")) throw error;
  }
  await prisma.mailIntakeMessage.update({ where: { id }, data: { classReason: "attached" } });
}

/** "Absender sperren": an exact-address deny rule, reversible in the settings. */
export async function blockSenderOf(
  userId: string,
  kind: "candidate" | "message",
  id: string
): Promise<Rule> {
  const from =
    kind === "candidate"
      ? (await prisma.mailIntakeCandidate.findFirst({ where: { id, userId } }))?.fromAddress
      : (await prisma.mailIntakeMessage.findFirst({ where: { id, userId } }))?.fromAddress;
  if (from === undefined) throw new AppError("No such mail", 404, "MAIL_MESSAGE_NOT_FOUND");
  if (!from) throw new AppError("The mail has no sender", 400, "MAIL_RULE_INVALID");
  return addRule(userId, "deny", from);
}
