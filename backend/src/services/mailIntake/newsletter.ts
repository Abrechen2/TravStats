/**
 * Newsletter detection for the mail intake (owner, 2026-11-29: a Berge & Meer newsletter reached
 * the inbox). A mail is a newsletter when it carries bulk-mail headers (List-Unsubscribe, List-Id,
 * Precedence: bulk/list/junk) AND nothing in it looks like a booking: no booking number, PNR or
 * check-in time. A booking confirmation that merely carries List-Unsubscribe has such a signal and
 * is parsed as ever. A sender the user added as a booking sender overrides the verdict.
 */
import { headerText, type MimeMessage } from "../email/mimeMessage";

const BULK_PRECEDENCE = /^(bulk|list|junk)$/i;

/** True when the header block marks a mass mailing. */
export function hasBulkHeaders(message: MimeMessage): boolean {
  const get = (name: string) => headerText(message, name)?.trim();
  if (get("list-unsubscribe") || get("list-id")) return true;
  return BULK_PRECEDENCE.test(get("precedence") ?? "");
}

/** A label that introduces a booking reference. */
const REFERENCE_LABEL =
  /(buchungs?\s?(?:nummer|nr\.?|code|referenz|bestätigungsnummer)|reservierungs?\s?(?:nummer|nr\.?|code)|vorgangs?\s?nummer|bestätigungs?\s?(?:nummer|code)|booking\s?(?:number|no\.?|reference|ref\.?|code|id)|confirmation\s?(?:number|no\.?|code)|reservation\s?(?:number|no\.?|code)|record\s?locator|ticket\s?(?:number|nr\.?)|ticketnummer|\bpnr\b)/gi;
/** What follows such a label: a code of capitals and digits with at least one digit. */
const REFERENCE_CODE = /^[\s:#.\-–]{0,8}(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{4,}\b/;
/** An online check-in with a date or time right after it. */
const CHECK_IN = /\b(?:online[-\s]?)?check[-\s]?in\b[^\n]{0,60}?\b\d{1,2}[:.]\d{2}\b/i;

/** Whether subject or text carries a booking number, PNR or check-in time. */
export function hasBookingSignal(subject: string | null, text: string): boolean {
  const haystack = `${subject ?? ""}\n${text}`;
  for (const match of haystack.matchAll(REFERENCE_LABEL)) {
    const after = haystack.slice(match.index + match[0].length, match.index + match[0].length + 40);
    if (REFERENCE_CODE.test(after)) return true;
  }
  return CHECK_IN.test(haystack);
}

/** The domain of an address, lowercased; null for none. */
function domainOf(address: string | null): string | null {
  const at = address ? address.lastIndexOf("@") : -1;
  return at > 0 && address ? address.slice(at + 1).toLowerCase() : null;
}

/** A sender rule: the user's own booking-sender domains override the newsletter verdict. */
export function senderOverrides(from: string | null, senderDomains: readonly string[]): boolean {
  const domain = domainOf(from);
  if (!domain) return false;
  return senderDomains.some((raw) => {
    const d = raw.trim().toLowerCase().replace(/^@/, "");
    return d !== "" && (domain === d || domain.endsWith(`.${d}`));
  });
}
