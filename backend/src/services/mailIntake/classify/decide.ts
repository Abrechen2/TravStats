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
import type { SenderProfile } from "./senderProfiles";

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

export function decideScan(
  c: Classification,
  opts: { neverNewsletters: boolean; profile: SenderProfile }
): { action: ScanAction; reason: string | null } {
  switch (c.mailClass) {
    case "booking_confirmation":
    case "booking_change":
    case "booking_cancellation":
      return { action: "candidate", reason: null };
    case "marketing":
      return opts.neverNewsletters
        ? { action: "exclude", reason: c.reason }
        : { action: "candidate", reason: null };
    case "other":
      // No booking words in the subject: a booking system's plain mail may still be one, a
      // mixed or advertising sender's is not worth listing.
      return opts.profile === "transactional" && c.marketingScore === 0
        ? { action: "candidate", reason: null }
        : { action: "exclude", reason: "no_confirmation_intent" };
    default:
      return { action: "exclude", reason: c.reason };
  }
}
