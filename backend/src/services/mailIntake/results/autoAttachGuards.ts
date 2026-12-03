/**
 * The guards an automatic attach must pass besides the exact match and the own mailbox
 * (security review of 2026-11-30, spec "Auto-attach"). Each failing guard leaves the result
 * `documentMissing` with "Anhängen" as the user's action — never an error.
 *
 * 1. Authenticated sender: the TOPMOST Authentication-Results header of the kept mail, written
 *    by the source's configured authserv-id (none configured → never authenticated), shows DMARC pass for the From domain, or DKIM pass with a signing domain
 *    aligned to it — AND that domain is a known booking provider of the sender catalogue.
 * 2. Not a blocked or excluded sender: no deny rule of the account matches, and the classifier
 *    did not exclude the mail.
 * 3. Not shared: the entry is not a copy of a shared entry and is not on a linked trip — a
 *    link there propagates into another account, so it stays a manual action.
 */
import { prisma } from "../../../db";
import logger from "../../../utils/logger";
import { readKept } from "../keptOriginal";
import { dmarcOf, fromAddressOf, topAuthResultsOf } from "../mailHeaders";
import { dkimPassDomains, resultClauses } from "../authResults";
import { brandOf } from "../prefilter";
import { prefilterRulesOf } from "../classify/judge";
import { loadRuleSet, ruleVerdict } from "../classify/rules";
import { errorForLog } from "../../../utils/logging/errorForLog";

export interface GuardMessage {
  status: string;
  fromAddress: string | null;
  subject: string | null;
  documentId: string | null;
  source: {
    authservId: string | null;
    senderDomains: string[];
    removedSenderDomains: string[];
  };
}

/** DKIM pass whose signing domain (header.d) is the From domain or a parent of it (relaxed). */
export function dkimAligned(authResults: string | null, fromAddress: string | null): boolean {
  const domain = fromAddress?.split("@")[1]?.toLowerCase();
  if (!authResults || !domain) return false;
  // Read per resinfo clause, never inside a comment or a quoted string (sender-controlled
  // text); a header that does not parse or contradicts itself vouches for nothing.
  const signers = dkimPassDomains(resultClauses(authResults)) ?? [];
  return signers.some((signer) => domain === signer || domain.endsWith(`.${signer}`));
}

/** Guard 1: an authenticated mail from a known booking provider. */
export async function authenticatedProvider(
  userId: string,
  message: GuardMessage
): Promise<boolean> {
  // Fail closed: without the receiver's authserv-id any header could be the sender's own.
  if (!message.documentId || !message.source.authservId) return false;
  let raw: Buffer;
  try {
    raw = await readKept(userId, message.documentId);
  } catch (error) {
    logger.warn({
      operation: "mail_import_auto_attach_original_unreadable",
      err: errorForLog(error),
    });
    return false;
  }
  // The From of the kept bytes, not the stored column: what the authentication vouched for.
  const from = fromAddressOf(raw);
  if (!from || from.toLowerCase() !== (message.fromAddress ?? "").toLowerCase()) return false;
  const results = topAuthResultsOf(raw, message.source.authservId);
  const authenticated = dmarcOf(results, from) === "pass" || dkimAligned(results, from);
  return authenticated && !!brandOf(from, prefilterRulesOf(message.source));
}

/** Guard 2: neither blocked by the account's rules nor excluded by the classifier. */
export async function notBlocked(userId: string, message: GuardMessage): Promise<boolean> {
  if (message.status === "excluded" || message.status === "rejected") return false;
  const rules = await loadRuleSet(userId);
  return ruleVerdict(rules, message.fromAddress, message.subject) !== "deny";
}

type Shareable = { tripId: string | null; shareKey: string | null } | null;

async function shareFacts(userId: string, type: string, id: string): Promise<Shareable> {
  const where = { id, userId };
  const select = { tripId: true, shareKey: true } as const;
  switch (type) {
    case "flight":
      return prisma.flight.findFirst({ where, select });
    case "lodgingStay":
      return prisma.lodgingStay.findFirst({ where, select });
    case "cruise":
      return prisma.cruise.findFirst({ where, select });
    case "railJourney":
      return prisma.railJourney.findFirst({ where, select });
    case "rentalBooking":
      return prisma.rentalBooking.findFirst({ where, select });
    case "busJourney":
      return prisma.busJourney.findFirst({ where, select });
    case "ferryJourney":
      return prisma.ferryJourney.findFirst({ where, select });
    default:
      return null;
  }
}

/** Guard 3: the entry is the account's alone — not a shared copy, not on a linked trip. */
export async function notShared(
  userId: string,
  entry: { type: string; id: string }
): Promise<boolean> {
  const facts = await shareFacts(userId, entry.type, entry.id);
  if (!facts || facts.shareKey) return false;
  if (!facts.tripId) return true;
  const trip = await prisma.trip.findFirst({
    where: { id: facts.tripId, userId },
    select: { shareGroupId: true },
  });
  return !!trip && !trip.shareGroupId;
}

export async function passesAutoAttachGuards(
  userId: string,
  message: GuardMessage,
  entry: { type: string; id: string }
): Promise<boolean> {
  return (
    (await notBlocked(userId, message)) &&
    (await notShared(userId, entry)) &&
    (await authenticatedProvider(userId, message))
  );
}
