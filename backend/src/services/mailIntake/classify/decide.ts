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
 */
import type { Classification } from "./classifier";

export type LiveAction = "propose" | "propose_update" | "attach" | "exclude" | "parse";

export interface LiveDecision {
  action: LiveAction;
  reason: string | null;
}

export function decideLive(
  c: Classification,
  opts: { matched: boolean; neverNewsletters: boolean }
): LiveDecision {
  switch (c.mailClass) {
    case "booking_confirmation":
      if (c.gate === "fail") return { action: "exclude", reason: "no_booking_evidence" };
      return opts.matched
        ? { action: "attach", reason: "already_present" }
        : { action: "propose", reason: null };
    case "booking_change":
    case "booking_cancellation":
      return opts.matched
        ? { action: "propose_update", reason: null }
        : { action: "exclude", reason: "change_unmatched" };
    case "pre_arrival":
      return opts.matched
        ? { action: "attach", reason: "attached" }
        : { action: "exclude", reason: "pre_arrival" };
    case "payment_receipt":
      return opts.matched
        ? { action: "attach", reason: "attached" }
        : { action: "exclude", reason: "payment_receipt" };
    case "marketing":
      // "Nie Newsletter" off: the parser decides, as before the classifier existed.
      return opts.neverNewsletters
        ? { action: "exclude", reason: c.reason }
        : { action: "parse", reason: null };
    case "review_request":
    case "loyalty_statement":
    case "account_notice":
      return { action: "exclude", reason: c.reason };
    default:
      return { action: "exclude", reason: "no_confirmation_intent" };
  }
}

export type ScanAction = "candidate" | "exclude";

export interface ScanDecisionInput {
  neverNewsletters: boolean;
  /** Whether the subject, the sender's domain or the travel catalogue names travel at all. */
  travel: boolean;
  /** Whether the flight or stay the subject names is already entered (`candidatePresence.ts`). */
  present?: boolean;
}

/**
 * The missing-bookings list holds booking classes only (owner, 2026-11-29). A mail whose
 * headers name nothing a booking would ("other") is excluded as unclear and waits in the
 * excluded list, where "doch importieren" brings it back; it is never counted as missing.
 * A booking class from a sender with no travel evidence is "keine Reisebuchung", and a
 * confirmation of a flight or stay already entered is "schon eingetragen" — never missing.
 */
export function decideScan(
  c: Classification,
  opts: ScanDecisionInput
): { action: ScanAction; reason: string | null } {
  switch (c.mailClass) {
    case "booking_confirmation":
    case "booking_change":
    case "booking_cancellation":
      if (!opts.travel) return { action: "exclude", reason: "not_travel" };
      // A change or cancellation of a known booking is exactly the mail worth listing.
      if (opts.present && c.mailClass === "booking_confirmation") {
        return { action: "exclude", reason: "already_present" };
      }
      return { action: "candidate", reason: null };
    case "marketing":
      return opts.neverNewsletters
        ? { action: "exclude", reason: c.reason }
        : { action: "candidate", reason: null };
    case "other":
      return { action: "exclude", reason: "unclear" };
    default:
      return { action: "exclude", reason: c.reason };
  }
}
