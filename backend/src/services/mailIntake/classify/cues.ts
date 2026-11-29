/**
 * The DE/EN words the mail classifier reads, written in `normalizeText` form (lowercase,
 * ä→ae, ö→oe, ü→ue, ß→ss, hyphens and runs of space as one space). Each list is weak on its
 * own: a cue names what a mail SAYS it is, never proof that it carries a booking.
 */

export const MAIL_CLASSES = [
  "booking_confirmation",
  "booking_change",
  "booking_cancellation",
  "pre_arrival",
  "review_request",
  "loyalty_statement",
  "marketing",
  "account_notice",
  "other",
] as const;

export type MailClass = (typeof MAIL_CLASSES)[number];

/** The classes that never become a booking proposal of their own. */
export const NON_BOOKING_CLASSES: readonly MailClass[] = [
  "pre_arrival",
  "review_request",
  "loyalty_statement",
  "marketing",
  "account_notice",
];

/** A cue list per class. A cue matches as a whole word sequence (word boundaries both ends). */
export const CUES = {
  cancellation: [
    "storniert",
    "stornierung",
    "stornobestaetigung",
    "storno",
    "annulliert",
    "annullierung",
    "cancelled",
    "canceled",
    "cancellation",
    "has been cancelled",
  ],
  change: [
    "geaendert",
    "aenderung",
    "aenderungen ihrer buchung",
    "umbuchung",
    "umgebucht",
    "flugplanaenderung",
    "zeitaenderung",
    "schedule change",
    "booking changed",
    "booking updated",
    "has been changed",
    "change to your booking",
    "itinerary change",
    "modified",
  ],
  /** Says outright that a booking is confirmed: beats a review or pre-arrival cue. */
  strongConfirmation: [
    "buchungsbestaetigung",
    "reservierungsbestaetigung",
    "bestaetigung ihrer buchung",
    "bestaetigung ihrer reservierung",
    "auftragsbestaetigung",
    "reisebestaetigung",
    "buchung bestaetigt",
    "reservierung bestaetigt",
    "ist bestaetigt",
    "booking confirmation",
    "reservation confirmation",
    "booking confirmed",
    "reservation confirmed",
    "is confirmed",
    "confirmation of your booking",
    "confirmation of your reservation",
    "e ticket",
    "eticket",
    "ihr ticket",
    "your ticket",
    "reiseunterlagen",
    "travel documents",
    "itinerary receipt",
    "flugschein",
  ],
  /** A booking is the topic, but the mail may as well be a reminder or an advert. */
  weakConfirmation: [
    "ihre buchung",
    "ihre reservierung",
    "ihre reise",
    "your booking",
    "your reservation",
    "your trip",
    "booking",
    "buchung",
    "reservierung",
    "reservation",
    "bestaetigung",
    "confirmation",
    "itinerary",
    "reiseplan",
    "ihr flug",
    "your flight",
    "ihre fahrt",
    "your journey",
    "ihre unterkunft",
    "ihr mietwagen",
    "your rental",
    "ihre kreuzfahrt",
    "your cruise",
  ],
  review: [
    "wie war ihr aufenthalt",
    "wie war ihre reise",
    "wie war ihr flug",
    "how was your stay",
    "how was your trip",
    "how was your flight",
    "bewerten sie",
    "bewertung abgeben",
    "ihre bewertung",
    "ihre meinung",
    "rate your",
    "leave a review",
    "write a review",
    "review your",
    "share your feedback",
    "feedback",
    "umfrage",
    "survey",
  ],
  preArrival: [
    "meldeschein",
    "upcoming stay",
    "upcoming trip",
    "upcoming reservation",
    "bevorstehender aufenthalt",
    "bevorstehende reise",
    "ihr bevorstehender",
    "ihre bevorstehende",
    "vor ihrer anreise",
    "before you arrive",
    "before your stay",
    "pre arrival",
    "check in formular",
    "check in form",
    "online check in",
    "check in ist geoeffnet",
    "check in is open",
    "check in now",
    "jetzt einchecken",
    "anreiseinformationen",
    "arrival information",
    "your stay at",
    "ihr aufenthalt in",
    "ihr aufenthalt im",
    "bald geht es los",
    "countdown",
  ],
  account: [
    "neue nachricht",
    "neue nachrichten",
    "new message",
    "new messages",
    "you have a message",
    "sie haben eine nachricht",
    "passwort",
    "password",
    "anmeldung",
    "sign in",
    "login",
    "log in",
    "sicherheitscode",
    "security code",
    "verification code",
    "bestaetigungscode",
    "verify your email",
    "e mail adresse bestaetigen",
    "konto bestaetigen",
    "kundenkonto",
    "your account",
    "ihr konto",
    "agb",
    "terms of service",
    "datenschutzerklaerung",
    "privacy policy",
  ],
  loyalty: [
    "meilen",
    "meilenkonto",
    "miles",
    "kontoauszug",
    "statement",
    "punktestand",
    "punkte",
    "points",
    "praemie",
    "praemien",
    "statusmeilen",
    "status miles",
    "bonusprogramm",
    "loyalty",
    "member",
    "mitglied",
  ],
  /** Strong on its own: the mail calls itself a newsletter. */
  newsletter: ["newsletter", "news letter"],
  marketing: [
    "angebot",
    "angebote",
    "sonderangebot",
    "deal",
    "deals",
    "sale",
    "rabatt",
    "gutschein",
    "nur heute",
    "jetzt buchen",
    "book now",
    "jetzt entdecken",
    "discover",
    "inspiration",
    "traumreise",
    "traumreisen",
    "last minute",
    "fruehbucher",
    "early bird",
    "special offer",
    "exclusive",
    "exklusiv",
    "gewinnspiel",
    "ab nur",
    "from only",
  ],
  /** Body words of a mass mailing. Each counts once. */
  unsubscribe: [
    "abbestellen",
    "abmelden",
    "newsletter abbestellen",
    "unsubscribe",
    "manage your subscription",
    "e mails nicht mehr erhalten",
    "no longer wish to receive",
  ],
  /** A forwarded mail: its own subject sits inside the body. */
  forwarded: [
    "forwarded message",
    "weitergeleitete nachricht",
    "urspruengliche nachricht",
    "original message",
  ],
} as const;

export type CueList = keyof typeof CUES;

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const compiled = new Map<CueList, RegExp>(
  (Object.keys(CUES) as CueList[]).map((key) => [
    key,
    new RegExp(`(?:^|[^a-z0-9])(${CUES[key].map(escape).join("|")})(?=$|[^a-z0-9])`),
  ])
);

/** The first cue of `list` in the normalised `text`, or null. */
export function findCue(list: CueList, text: string): string | null {
  const match = compiled.get(list)!.exec(text);
  return match ? match[1] : null;
}

/** How many distinct cues of `list` the normalised `text` carries. */
export function countCues(list: CueList, text: string): number {
  return CUES[list].filter((cue) =>
    new RegExp(`(?:^|[^a-z0-9])${escape(cue)}(?=$|[^a-z0-9])`).test(text)
  ).length;
}
