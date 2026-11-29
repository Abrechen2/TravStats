/**
 * Booking evidence in a mail's text: labelled booking numbers, travel dates, an itinerary, a
 * price and a reservation status, each with the snippet it was read from so the excluded list
 * and the tests can show WHY. Reads plain text only — no link is followed, no image loaded.
 *
 * An advertised price or date is not evidence: a price needs a total label ("Gesamtpreis",
 * "Total"), a date needs a travel label ("Anreise", "Abflug", "Check-in"), and a reference
 * needs its label ("Buchungsnummer", "PNR") with a code right after it.
 */

export interface EvidenceItem {
  value: string;
  snippet: string;
}

export interface Evidence {
  references: EvidenceItem[];
  dates: EvidenceItem[];
  /** Dates without a travel label: evidence only next to an itinerary. */
  anyDates: EvidenceItem[];
  itinerary: EvidenceItem[];
  prices: EvidenceItem[];
  status: EvidenceItem[];
}

const REFERENCE_LABEL =
  /(buchungs?\s?-?(?:nummer|nr\.?|code|referenz)|buchungsbest[äa]tigungsnummer|reservierungs?\s?-?(?:nummer|nr\.?|code)|vorgangs?\s?-?nummer|auftrags?\s?-?nummer|best[äa]tigungs?\s?-?(?:nummer|code)|booking\s?(?:number|no\.?|reference|ref\.?|code|id)|confirmation\s?(?:number|no\.?|code)|reservation\s?(?:number|no\.?|code|id)|record\s?locator|ticket\s?(?:number|nr\.?)|ticketnummer|\bpnr\b|filecode|reisenummer)/gi;
/** A code of capitals and digits after the label (a PNR may be all letters). */
const REFERENCE_CODE = /^[\s:#.\-–]{0,8}([A-Z0-9][A-Z0-9-]{4,19})\b/;

const DATE_LABEL =
  /(check[\s-]?in|check[\s-]?out|anreise|abreise|ankunft|abfahrt|abflug|hinflug|r[üu]ckflug|reisetermin|reisedatum|reisezeitraum|zeitraum|departure|arrival|travel date|date of travel|outbound|return|pick[\s-]?up|abholung|einschiffung|embarkation)/gi;
const MONTHS =
  "jan|feb|m[äa]r|mar|apr|mai|may|jun|jul|aug|sep|okt|oct|nov|dez|dec|januar|februar|m[äa]rz|march|april|juni|june|juli|july|august|september|oktober|october|november|dezember|december|january|february";
const DATE_VALUE = new RegExp(
  `(\\b\\d{1,2}\\.\\s?\\d{1,2}\\.\\s?(?:\\d{4}|\\d{2})\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}\\.?\\s(?:${MONTHS})\\.?\\s\\d{4}\\b|\\b(?:${MONTHS})\\.?\\s\\d{1,2},?\\s\\d{4}\\b|\\b\\d{1,2}/\\d{1,2}/\\d{2,4}\\b)`,
  "i"
);

/** Two IATA codes joined by an arrow or dash, or "von X nach Y" / "from X to Y". */
const ITINERARY =
  /(\b[A-Z]{3}\s?(?:-|–|—|→|>|\/)\s?[A-Z]{3}\b|\bvon\s+[A-ZÄÖÜ][\p{L}.-]+(?:\s[A-ZÄÖÜ][\p{L}.-]+)?\s+nach\s+[A-ZÄÖÜ][\p{L}.-]+|\bfrom\s+[A-Z][\p{L}.-]+(?:\s[A-Z][\p{L}.-]+)?\s+to\s+[A-Z][\p{L}.-]+)/gu;

const PRICE_LABEL =
  /(gesamtpreis|reisepreis|gesamtbetrag|endpreis|zu zahlen|bezahlt|total(?:\s(?:price|amount|due))?|amount paid|grand total|price paid)/gi;
const PRICE_VALUE =
  /((?:€|eur|usd|\$|chf|gbp|£)\s?\d[\d.,]*|\d[\d.,]*\s?(?:€|eur|usd|\$|chf|gbp|£))/i;

const STATUS =
  /\b(best[äa]tigt|gebucht|confirmed|storniert|cancell?ed|ge[äa]ndert|changed|ticketed|ausgestellt)\b/gi;

const MAX_ITEMS = 3;
const LOOKAHEAD = 60;

function snippetAt(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 20);
  const end = Math.min(text.length, index + length + 30);
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

function labelled(text: string, label: RegExp, value: RegExp): EvidenceItem[] {
  const out: EvidenceItem[] = [];
  for (const match of text.matchAll(label)) {
    const from = match.index + match[0].length;
    const after = text.slice(from, from + LOOKAHEAD);
    const hit = value.exec(after);
    if (!hit) continue;
    const found = hit[1] ?? hit[0];
    out.push({
      value: found.trim(),
      snippet: snippetAt(text, match.index, match[0].length + hit.index + found.length),
    });
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

/** A reference code carries a digit or is a six-letter PNR; "BITTE" after a label is not one. */
const isCode = (code: string): boolean => /\d/.test(code) || /^[A-Z]{6}$/.test(code);

export function extractEvidence(subject: string | null, text: string): Evidence {
  const haystack = `${subject ?? ""}\n${text}`.slice(0, 60_000);
  const references = labelled(haystack, REFERENCE_LABEL, REFERENCE_CODE).filter((r) =>
    isCode(r.value)
  );
  const dates = labelled(haystack, DATE_LABEL, DATE_VALUE);
  const anyDates: EvidenceItem[] = [];
  for (const match of haystack.matchAll(new RegExp(DATE_VALUE.source, "gi"))) {
    anyDates.push({ value: match[1], snippet: snippetAt(haystack, match.index, match[0].length) });
    if (anyDates.length >= MAX_ITEMS) break;
  }
  const itinerary: EvidenceItem[] = [];
  for (const match of haystack.matchAll(ITINERARY)) {
    itinerary.push({ value: match[0], snippet: snippetAt(haystack, match.index, match[0].length) });
    if (itinerary.length >= MAX_ITEMS) break;
  }
  const prices = labelled(haystack, PRICE_LABEL, PRICE_VALUE);
  const status: EvidenceItem[] = [];
  for (const match of haystack.matchAll(STATUS)) {
    status.push({
      value: match[1].toLowerCase(),
      snippet: snippetAt(haystack, match.index, match[0].length),
    });
    if (status.length >= MAX_ITEMS) break;
  }
  return { references, dates, anyDates, itinerary, prices, status };
}

/**
 * Reservation-specific evidence that hangs together: a labelled reference, or a labelled
 * travel date together with an itinerary, a total price or a reservation status. A price or
 * a reference is not required — many genuine confirmations carry neither. An unlabelled date
 * counts next to an itinerary ("from FRA to JFK on 12 Nov 2026").
 */
export function isCoherent(evidence: Evidence): boolean {
  if (evidence.references.length > 0) return true;
  if (evidence.anyDates.length > 0 && evidence.itinerary.length > 0) return true;
  if (evidence.dates.length === 0) return false;
  return evidence.itinerary.length > 0 || evidence.prices.length > 0 || evidence.status.length > 0;
}

/** The references as found and without spaces or dashes; the lookup compares both spellings. */
export function referenceKeys(evidence: Evidence): string[] {
  return [
    ...new Set(evidence.references.flatMap((r) => [r.value, r.value.replace(/[\s-]+/g, "")])),
  ].filter((key) => key.length >= 5);
}
