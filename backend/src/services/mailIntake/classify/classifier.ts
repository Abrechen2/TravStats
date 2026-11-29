/**
 * The evidence-gated mail classifier (owner report 2026-11-29: a full "Postfach durchsuchen"
 * proposed "Sie haben neue Nachrichten", "Upcoming stay", review requests, a Meldeschein and
 * Berge & Meer adverts as bookings).
 *
 * Sender, keywords and headers SELECT a mail and name what it says it is; none of them alone
 * makes a booking. A booking proposal needs explicit confirmation intent plus coherent
 * reservation evidence from the text (`evidence.ts`) — the creation gate. Headers such as
 * List-Unsubscribe are marketing evidence, never a hard reject: plenty of genuine
 * confirmations carry one.
 *
 * Works on headers alone (the scan, which never opens a mail) and on headers plus text (the
 * live intake and an import). Without text the gate cannot be decided and says "unknown".
 */
import { normalizeText } from "../prefilter";
import { countCues, findCue, type MailClass } from "./cues";
import { extractEvidence, isCoherent, type Evidence } from "./evidence";
import { isPropertyRelay, type SenderProfile } from "./senderProfiles";

/** Bump when a change to the rules should re-judge stored rows (`reclassify.ts`). */
export const CLASSIFIER_VERSION = 2;

export interface BulkHeaders {
  listUnsubscribe?: boolean;
  listId?: boolean;
  /** The Precedence header value, if any. */
  precedence?: string | null;
  /** The Auto-Submitted header value, if any. */
  autoSubmitted?: string | null;
}

export interface ClassifyInput {
  from: string | null;
  subject: string | null;
  bulk: BulkHeaders;
  profile: SenderProfile;
  /** Plain text of the body; absent for a header-only judgement. */
  text?: string | null;
  /** Ticket, voucher or calendar files attached. */
  attachments?: number;
}

export type Gate = "pass" | "fail" | "unknown";

export interface Classification {
  mailClass: MailClass;
  /** Stable codes naming what decided it (`subject:review`, `header:list_unsubscribe`, …). */
  signals: string[];
  /** The one reason shown with an excluded mail; null when the mail goes on. */
  reason: string | null;
  gate: Gate;
  explicitIntent: boolean;
  marketingScore: number;
  evidence: Evidence | null;
}

const EMPTY_EVIDENCE: Evidence = {
  references: [],
  dates: [],
  anyDates: [],
  itinerary: [],
  prices: [],
  status: [],
};
const BODY_LIMIT = 20_000;
/** At or above this, a mail without explicit booking intent is an advert. */
export const MARKETING_THRESHOLD = 2;

/** A forwarded mail's own subject ("Betreff:" / "Subject:" after the forward marker). */
function forwardedSubject(text: string): string | null {
  const norm = normalizeText(text.slice(0, 4000));
  if (!findCue("forwarded", norm)) return null;
  const match = /^\s*(?:subject|betreff)\s*:\s*(.+)$/im.exec(text.slice(0, 4000));
  return match ? match[1].trim() : null;
}

function marketingScoreOf(
  input: ClassifyInput,
  subjectN: string,
  bodyN: string
): {
  score: number;
  signals: string[];
} {
  const signals: string[] = [];
  const bulk = input.bulk;
  if (bulk.listUnsubscribe) signals.push("header:list_unsubscribe");
  if (bulk.listId) signals.push("header:list_id");
  if (bulk.precedence && /^(bulk|list|junk)$/i.test(bulk.precedence.trim())) {
    signals.push("header:precedence");
  }
  if (bulk.autoSubmitted && !/^no$/i.test(bulk.autoSubmitted.trim())) {
    // Weak: booking systems send auto-generated mail too. Only counts with other signals.
    signals.push("header:auto_submitted");
  }
  let score = signals.filter((s) => s !== "header:auto_submitted").length;
  const subjectAds = countCues("marketing", subjectN);
  if (subjectAds > 0) {
    signals.push("subject:marketing");
    score += Math.min(2, subjectAds);
  }
  if (bodyN) {
    if (findCue("unsubscribe", bodyN)) {
      signals.push("body:unsubscribe");
      score += 1;
    }
    if (findCue("newsletter", bodyN)) {
      signals.push("body:newsletter");
      score += 1;
    }
    if (countCues("marketing", bodyN) >= 3) {
      signals.push("body:marketing");
      score += 1;
    }
  }
  if (input.profile === "marketing") {
    signals.push("profile:marketing");
    score += 2;
  }
  if (signals.includes("header:auto_submitted") && score > 0) score += 1;
  return { score, signals };
}

type SubjectClass = { mailClass: MailClass; signal: string; strong: boolean } | null;

/** What the subject says the mail is, strongest cue first. */
function subjectClass(subjectN: string): SubjectClass {
  if (findCue("newsletter", subjectN)) {
    return { mailClass: "marketing", signal: "subject:newsletter", strong: true };
  }
  if (findCue("accountStrong", subjectN)) {
    return { mailClass: "account_notice", signal: "subject:account", strong: true };
  }
  if (findCue("paymentIssue", subjectN)) {
    return { mailClass: "payment_receipt", signal: "subject:payment", strong: true };
  }
  if (findCue("cancellation", subjectN)) {
    return { mailClass: "booking_cancellation", signal: "subject:cancellation", strong: true };
  }
  // Before the change cues: "Ihr Sitzplatz hat sich geändert" is a detail of the day.
  if (findCue("dayOfTravel", subjectN)) {
    return { mailClass: "pre_arrival", signal: "subject:day_of_travel", strong: true };
  }
  if (findCue("change", subjectN)) {
    return { mailClass: "booking_change", signal: "subject:change", strong: true };
  }
  if (findCue("upsell", subjectN)) {
    return { mailClass: "marketing", signal: "subject:upsell", strong: true };
  }
  if (findCue("reviewStrong", subjectN)) {
    return { mailClass: "review_request", signal: "subject:review", strong: true };
  }
  if (findCue("strongConfirmation", subjectN)) {
    return { mailClass: "booking_confirmation", signal: "subject:confirmation", strong: true };
  }
  if (findCue("payment", subjectN)) {
    return { mailClass: "payment_receipt", signal: "subject:payment", strong: true };
  }
  if (findCue("review", subjectN)) {
    return { mailClass: "review_request", signal: "subject:review", strong: true };
  }
  if (findCue("preArrival", subjectN)) {
    return { mailClass: "pre_arrival", signal: "subject:pre_arrival", strong: true };
  }
  if (findCue("account", subjectN)) {
    return { mailClass: "account_notice", signal: "subject:account", strong: true };
  }
  if (findCue("loyalty", subjectN)) {
    return { mailClass: "loyalty_statement", signal: "subject:loyalty", strong: true };
  }
  if (findCue("weakConfirmation", subjectN)) {
    return { mailClass: "booking_confirmation", signal: "subject:booking_topic", strong: false };
  }
  return null;
}

const BOOKING_CLASSES: readonly MailClass[] = [
  "booking_confirmation",
  "booking_change",
  "booking_cancellation",
];

/** The reason an excluded mail is shown with. */
function exclusionReason(mailClass: MailClass, signals: string[]): string | null {
  switch (mailClass) {
    case "marketing":
      return signals.includes("subject:newsletter") || signals.includes("body:newsletter")
        ? "newsletter"
        : "marketing_signals";
    case "review_request":
      return "review_request";
    case "pre_arrival":
      return "pre_arrival";
    case "payment_receipt":
      return "payment_receipt";
    case "loyalty_statement":
      return "loyalty";
    case "account_notice":
      return "account_notice";
    default:
      return null;
  }
}

export function classifyMail(input: ClassifyInput): Classification {
  const text = input.text ?? null;
  const inner = text ? forwardedSubject(text) : null;
  const subjectN = normalizeText([input.subject, inner].filter(Boolean).join(" \n "));
  const bodyN = text ? normalizeText(text.slice(0, BODY_LIMIT)) : "";
  const marketing = marketingScoreOf(input, subjectN, bodyN);
  const signals = [...marketing.signals];
  if (inner) signals.push("forwarded");

  const fromSubject = subjectClass(subjectN);
  let mailClass: MailClass = fromSubject?.mailClass ?? "other";
  if (fromSubject) signals.push(fromSubject.signal);
  // A property writing through a platform's relay ("Ruhetag …", the hotel's name alone) is a
  // message about a stay, not a booking of its own.
  if (!fromSubject && isPropertyRelay(input.from)) {
    mailClass = "account_notice";
    signals.push("sender:property_message");
  }

  const bodyStrong = !!bodyN && !!findCue("strongConfirmation", bodyN);
  if (!fromSubject && bodyStrong) {
    mailClass = "booking_confirmation";
    signals.push("body:confirmation");
  }
  const explicitIntent =
    (fromSubject?.strong === true && BOOKING_CLASSES.includes(fromSubject.mailClass)) ||
    (BOOKING_CLASSES.includes(mailClass) && bodyStrong);

  const evidence = text ? extractEvidence(input.subject, text) : null;
  const coherent = evidence ? isCoherent(evidence) : false;
  if (evidence?.references.length) signals.push("evidence:reference");
  if (evidence?.dates.length) signals.push("evidence:date");

  // A ticket or calendar file plus a labelled reference is a booking topic of its own.
  if (mailClass === "other" && (input.attachments ?? 0) > 0 && evidence?.references.length) {
    mailClass = "booking_confirmation";
    signals.push("attachment:with_reference");
  }

  let gate: Gate = "unknown";
  if (BOOKING_CLASSES.includes(mailClass) && evidence) {
    // A mere booking topic ("Ihre Buchung") needs the same evidence and no mass-mail signals.
    const topicWithEvidence = coherent && marketing.score < MARKETING_THRESHOLD;
    // Explicit intent with a ticket, voucher or PDF attached: the details live in the
    // attachment, which the parser reads — the text alone cannot be asked for them.
    const detailsAttached = explicitIntent && (input.attachments ?? 0) > 0;
    gate = (explicitIntent && coherent) || topicWithEvidence || detailsAttached ? "pass" : "fail";
  }

  // Profiles: a loyalty programme's or a pure advertiser's mail stays theirs unless it
  // passes the gate (Lufthansa via Miles & More still confirms bookings sometimes).
  if (input.profile === "loyalty" && gate !== "pass" && mailClass !== "booking_cancellation") {
    if (mailClass === "booking_confirmation" || mailClass === "other") {
      mailClass = "loyalty_statement";
      signals.push("profile:loyalty");
    }
  }
  if (input.profile === "marketing" && gate !== "pass" && mailClass !== "marketing") {
    if (mailClass === "booking_confirmation" || mailClass === "other") mailClass = "marketing";
  }
  // Mass-mail signals win over a mere booking topic, never over explicit intent with evidence.
  if (
    marketing.score >= MARKETING_THRESHOLD &&
    gate !== "pass" &&
    !explicitIntent &&
    (mailClass === "other" || mailClass === "booking_confirmation")
  ) {
    mailClass = "marketing";
  }

  return {
    mailClass,
    signals,
    reason: exclusionReason(mailClass, signals),
    gate,
    explicitIntent,
    marketingScore: marketing.score,
    evidence: evidence ?? (text === null ? null : EMPTY_EVIDENCE),
  };
}
