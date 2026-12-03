/**
 * The classifier wired to a real mail: reads the text once, applies the user's rules, the
 * sender profile and the existing-booking match, and returns the decision the pipeline acts on.
 */
import logger from "../../../utils/logger";
import { extractEmailFromFile } from "../../emailExtractor";
import { headerText } from "../../email/mimeMessage";
import type { MailHeaders } from "../mailHeaders";
import { brandOf, buildRules, type PrefilterRules } from "../prefilter";
import { findBookingByReference, type MatchedEntry } from "./bookingLookup";
import { classifyMail, type BulkHeaders, type Classification } from "./classifier";
import { decideLive, type LiveDecision } from "./decide";
import { referenceKeys } from "./evidence";
import { hasTravelEvidence } from "./travelEvidence";
import { isPresent, loadPresence, type Presence } from "../candidatePresence";
import { loadRuleSet, ruleVerdict, type RuleSet } from "./rules";
import { profileOf, type SenderProfile } from "./senderProfiles";
import type { MimeMessage } from "../../email/mimeMessage";
import { errorForLog } from "../../../utils/logging/errorForLog";

export interface JudgeSource {
  senderDomains?: readonly string[];
  removedSenderDomains?: readonly string[];
  neverNewsletters?: boolean;
}

export interface Judgement {
  classification: Classification;
  decision: LiveDecision;
  entry: MatchedEntry | null;
  profile: SenderProfile;
  /**
   * DMARC vouched for the From address AND it is a booking sender of this source or one the
   * user allowed. Marks an attach suggestion as trusted; it never links anything on its own.
   */
  trusted: boolean;
}

export function bulkHeadersOf(message: MimeMessage): BulkHeaders {
  const get = (name: string) => headerText(message, name)?.trim() || null;
  return {
    listUnsubscribe: !!get("list-unsubscribe"),
    listId: !!get("list-id"),
    precedence: get("precedence"),
    autoSubmitted: get("auto-submitted"),
  };
}

export function prefilterRulesOf(source: JudgeSource): PrefilterRules {
  return buildRules({
    senderDomains: [...(source.senderDomains ?? [])],
    removedSenderDomains: [...(source.removedSenderDomains ?? [])],
    subjectKeywords: [],
    removedSubjectKeywords: [],
  });
}

/** The sender profile of `from` for this source (its booking-sender list counts as transactional). */
export function profileFor(from: string | null, source: JudgeSource): SenderProfile {
  return profileOf(from, !!brandOf(from, prefilterRulesOf(source)));
}

export async function judgeMail(
  source: JudgeSource,
  userId: string,
  headers: MailHeaders,
  raw: Buffer,
  ruleSet?: RuleSet,
  /** A caller judging many mails of one account reads its entries once. */
  presence?: Presence
): Promise<Judgement> {
  const profile = profileFor(headers.from, source);
  const rules = ruleSet ?? (await loadRuleSet(userId));
  let text: string | null = null;
  let attachments = 0;
  try {
    const extracted = extractEmailFromFile(raw, "mail.eml");
    text = extracted.text ?? "";
    attachments = extracted.attachments?.length ?? 0;
  } catch (error) {
    // Unreadable body: judged on its headers, and a header-only verdict never excludes a
    // booking topic — the parser then records its own failure, visibly.
    logger.warn({ operation: "mail_intake_classify_body_unreadable", err: errorForLog(error) });
  }
  const classification = classifyMail({
    from: headers.from,
    subject: headers.subject,
    bulk: bulkHeadersOf(headers.message),
    profile,
    text,
    attachments,
  });
  if (ruleVerdict(rules, headers.from, headers.subject) === "deny") {
    return {
      classification,
      decision: { action: "exclude", reason: "sender_denied" },
      entry: null,
      profile,
      trusted: false,
    };
  }
  const evidence = classification.evidence;
  const entry = evidence ? await findBookingByReference(userId, referenceKeys(evidence)) : null;
  // The same shared verdict as the scan (`decideMail`): travel evidence and the
  // already-entered match read the same header fields here.
  const travel = hasTravelEvidence({
    subject: headers.subject,
    from: headers.from,
    kind: brandOf(headers.from, prefilterRulesOf(source))?.kind ?? null,
    text,
  });
  // A reference match already names the entry (an attach suggestion); the header match only
  // decides when there is none.
  const present =
    !entry &&
    travel &&
    classification.mailClass === "booking_confirmation" &&
    isPresent(headers.subject, headers.sentAt, presence ?? (await loadPresence(userId)));
  const decision = decideLive(classification, {
    matched: !!entry,
    neverNewsletters: source.neverNewsletters ?? true,
    travel,
    present,
    bodyUnreadable: text === null,
  });
  const trusted =
    headers.dmarc === "pass" &&
    (!!brandOf(headers.from, prefilterRulesOf(source)) ||
      ruleVerdict(rules, headers.from, headers.subject) === "allow");
  return { classification, decision, entry, profile, trusted };
}
