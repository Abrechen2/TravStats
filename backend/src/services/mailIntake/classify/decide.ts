/**
 * What happens to a classified mail. Kept apart from the classifier so the class, the
 * evidence and the existing-booking match stay three separate answers.
 *
 * Live intake and import (headers + text):
 * - a confirmation that passes the gate becomes a proposal; one whose reference an entry
 *   already carries becomes an attach suggestion for that entry instead (the duplicate match);
 * - a change or cancellation becomes an update proposal for a matched booking only; an
 *   unmatched one waits in the excluded list for review — never a new booking;
 * - pre-arrival mail ("Meldeschein", "upcoming stay") becomes an attach suggestion for a
 *   matched booking and never creates one. "attach" never links on its own: the user confirms
 *   (`exclusions.acceptAttach`), because a sender can be forged and a link reaches shared trips;
 * - review requests, loyalty statements, account notices and adverts are excluded, with the
 *   reason shown.
 *
 * The scan (headers only) cannot see evidence, so it keeps booking-topic mail as candidates and
 * excludes what the headers already show to be something else.
 *
 * Both paths start from ONE shared verdict (`decideMail`): unclear, not travel, already
 * entered and every non-booking class exclude a mail the same way in the scan and the live
 * intake. The live path only refines what the shared verdict keeps (body evidence, the
 * reference match) and turns a day-of-travel mail or a receipt into an attach suggestion when
 * its reference matches an entry.
 */
import type { Classification } from "./classifier";

export interface DecisionInput {
  neverNewsletters: boolean;
  /** Whether the subject, the sender's domain or the travel catalogue names travel at all. */
  travel: boolean;
  /** Whether the flight or stay the subject names is already entered (`candidatePresence.ts`). */
  present?: boolean;
}

/** Kept apart for compatibility: the scan's input is exactly the shared one. */
export type ScanDecisionInput = DecisionInput;

export interface SharedDecision {
  action: "keep" | "exclude";
  reason: string | null;
}

/**
 * The verdict both paths share (owner, 2026-11-29). The missing list holds booking classes
 * only: a mail that names nothing a booking would ("other") is unclear and waits in the
 * excluded list, where "doch importieren" brings it back. A booking class from a sender with
 * no travel evidence is "keine Reisebuchung", and a confirmation of a flight or stay already
 * entered is "schon eingetragen" — a change or cancellation of it is exactly the mail worth
 * keeping.
 */
export function decideMail(c: Classification, opts: DecisionInput): SharedDecision {
  switch (c.mailClass) {
    case "booking_confirmation":
    case "booking_change":
    case "booking_cancellation":
      if (!opts.travel) return { action: "exclude", reason: "not_travel" };
      if (opts.present && c.mailClass === "booking_confirmation") {
        return { action: "exclude", reason: "already_present" };
      }
      return { action: "keep", reason: null };
    case "marketing":
      // "Nie Newsletter" off: the mail goes on, as before the classifier existed.
      return opts.neverNewsletters
        ? { action: "exclude", reason: c.reason }
        : { action: "keep", reason: null };
    case "other":
      return { action: "exclude", reason: "unclear" };
    default:
      return { action: "exclude", reason: c.reason };
  }
}

export type ScanAction = "candidate" | "exclude";

export function decideScan(
  c: Classification,
  opts: ScanDecisionInput
): { action: ScanAction; reason: string | null } {
  const shared = decideMail(c, opts);
  return shared.action === "keep"
    ? { action: "candidate", reason: null }
    : { action: "exclude", reason: shared.reason };
}

export type LiveAction = "propose" | "propose_update" | "attach" | "exclude" | "parse";

export interface LiveDecision {
  action: LiveAction;
  reason: string | null;
}

export interface LiveDecisionInput extends DecisionInput {
  /** An entry carries a reference the mail's text names (`bookingLookup.ts`). */
  matched: boolean;
  /** The body could not be read: a kept mail goes to the parser, which reports its own failure. */
  bodyUnreadable?: boolean;
}

export function decideLive(c: Classification, opts: LiveDecisionInput): LiveDecision {
  // Belongs to an existing booking and never creates one: attach when the reference matches.
  if (opts.matched && (c.mailClass === "pre_arrival" || c.mailClass === "payment_receipt")) {
    return { action: "attach", reason: "attached" };
  }
  const shared = decideMail(c, opts);
  if (shared.action === "exclude") return { action: "exclude", reason: shared.reason };
  if (opts.bodyUnreadable && c.gate === "unknown") return { action: "parse", reason: null };
  switch (c.mailClass) {
    case "booking_confirmation":
      if (opts.matched) return { action: "attach", reason: "already_present" };
      if (c.gate === "fail") return { action: "exclude", reason: "no_booking_evidence" };
      return { action: "propose", reason: null };
    case "booking_change":
    case "booking_cancellation":
      return opts.matched
        ? { action: "propose_update", reason: null }
        : { action: "exclude", reason: "change_unmatched" };
    default:
      // A kept advert ("Nie Newsletter" off): the parser decides.
      return { action: "parse", reason: null };
  }
}
