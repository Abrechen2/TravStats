/**
 * A suggestion for the personal mailbox's authserv-id (spec 2026-11-30-mail-import-results,
 * "As built (rc.59)"), read from the mails the account already fetched: the authserv-id of each
 * kept mail's TOPMOST Authentication-Results header. Offered only when at least
 * `MIN_AGREEING_MAILS` mails name the same id and no mail names another — and never set by
 * itself: on a single mail the first header may be the sender's own forgery, so the user
 * confirms the value before auto-attach trusts it.
 */
import { prisma } from "../../db";
import logger from "../../utils/logger";
import { readKept } from "./keptOriginal";
import { topAuthservIdOf } from "./mailHeaders";
import { errorForLog } from "../../utils/logging/errorForLog";

/** Agreeing mails needed before an id is offered. */
export const MIN_AGREEING_MAILS = 10;
/** The newest kept mails read for the suggestion. */
const MAILS_READ = 100;

export interface AuthservSuggestion {
  authservId: string;
  /** How many of the read mails carry it on top. */
  mailCount: number;
}

export async function suggestAuthservId(userId: string): Promise<AuthservSuggestion | null> {
  const source = await prisma.mailIntakeSource.findUnique({
    where: { userId },
    select: { id: true },
  });
  if (!source) return null;
  const mails = await prisma.mailIntakeMessage.findMany({
    where: { sourceId: source.id, userId, documentId: { not: null } },
    select: { documentId: true },
    orderBy: { createdAt: "desc" },
    take: MAILS_READ,
  });
  const counts = new Map<string, number>();
  for (const mail of mails) {
    let id: string | null;
    try {
      id = topAuthservIdOf(await readKept(userId, mail.documentId!));
    } catch (error) {
      // A kept original that is gone says nothing either way.
      logger.debug({ operation: "mail_authserv_suggestion_unreadable", err: errorForLog(error) });
      continue;
    }
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  if (counts.size !== 1) return null;
  const [[authservId, mailCount]] = [...counts.entries()];
  return mailCount >= MIN_AGREEING_MAILS ? { authservId, mailCount } : null;
}
