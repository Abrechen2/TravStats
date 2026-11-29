/**
 * What a sender usually sends, per domain (and its subdomains) or exact address. A profile
 * raises or lowers how much a mail is worth inspecting; it never proves a booking — a known
 * brand or a `no-reply` address says nothing about whether THIS mail confirms one.
 *
 * - transactional: books things and mostly writes about them (an airline's booking system).
 * - mixed: the same address sends bookings and adverts (Berge & Meer's `keine-antwort@`).
 * - loyalty: a frequent-flyer or bonus programme (Miles & More): statements, not bookings.
 * - marketing: an address that only advertises (`newsletter.*`).
 */
export type SenderProfile = "transactional" | "mixed" | "loyalty" | "marketing" | "unknown";

/** Seeded profiles. A key with "@" is an exact address, otherwise a domain. */
const PROFILES: Record<string, Exclude<SenderProfile, "unknown">> = {
  "berge-meer.de": "mixed",
  "bergeundmeer.de": "mixed",
  "miles-and-more.com": "loyalty",
  "milesandmore.com": "loyalty",
  "mail.miles-and-more.com": "loyalty",
  "news.lufthansa.com": "marketing",
  "newsletter.lufthansa.com": "marketing",
  "booking.com": "mixed",
  "airbnb.com": "mixed",
  "airbnb.de": "mixed",
  "expedia.com": "mixed",
  "expedia.de": "mixed",
  "hotels.com": "mixed",
  "tui.com": "mixed",
  "tui.de": "mixed",
  "check24.de": "mixed",
  "opodo.de": "mixed",
  "ab-in-den-urlaub.de": "mixed",
  "holidaycheck.de": "mixed",
  "trivago.de": "marketing",
  "payback.de": "loyalty",
  "payback.net": "loyalty",
  "hhonors.com": "loyalty",
  "marriottbonvoy.com": "loyalty",
  "accor-mail.com": "mixed",
  "ihg.com": "mixed",
};

/** Subdomain prefixes that only ever carry adverts. */
const MARKETING_LABELS =
  /^(news|newsletter|newsletters|promo|promotions|marketing|angebote|offers|info-mail|mailing)\./;

const domainOf = (address: string): string | null => {
  const at = address.lastIndexOf("@");
  return at > 0 ? address.slice(at + 1).toLowerCase() : null;
};

/**
 * The profile of `from`: exact address first, then the domain and its parents, then a
 * marketing subdomain; a domain on the booking-sender list counts as transactional.
 */
export function profileOf(from: string | null, isBookingSender: boolean): SenderProfile {
  if (!from) return "unknown";
  const address = from.toLowerCase();
  if (PROFILES[address]) return PROFILES[address];
  const domain = domainOf(address);
  if (domain) {
    const labels = domain.split(".");
    for (let i = 0; i < labels.length - 1; i += 1) {
      const hit = PROFILES[labels.slice(i).join(".")];
      if (hit) return hit;
    }
    if (MARKETING_LABELS.test(domain)) return "marketing";
  }
  return isBookingSender ? "transactional" : "unknown";
}

/** Relay domains through which a property writes to its guest (booking.com's hotel messages). */
const PROPERTY_RELAYS = ["property.booking.com"];

/** Whether `from` is a property's message relayed by a booking platform. */
export function isPropertyRelay(from: string | null): boolean {
  const domain = from ? domainOf(from.toLowerCase()) : null;
  return !!domain && PROPERTY_RELAYS.some((r) => domain === r || domain.endsWith(`.${r}`));
}
