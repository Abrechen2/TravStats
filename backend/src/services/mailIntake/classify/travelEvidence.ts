/**
 * Does a booking-looking mail concern travel at all? Owner report 2026-11-29: a test-centre
 * appointment ("MediPrime - Buchungsbestätigung"), a DIY-store pickup ("Bestätigung deiner
 * OBI Reservierung") and a games-console pre-order were listed as missing bookings.
 *
 * Deliberately generous (the live intake also reads the top of the body): a sender in the travel catalogue (`kind`), a travel
 * word in the subject (flight, stay, rail, car, cruise, ferry, bus or activity) or a travel
 * word in the sender's domain keeps the mail. Only a mail with none of them is "keine
 * Reisebuchung". Stems match inside compounds ("Flugbuchung", "Mietobjekt-Reservierung").
 */
import { normalizeText } from "../prefilter";

const SUBJECT_STEMS = [
  "flug",
  "flight",
  "boarding",
  "bordkarte",
  "sitzplatz",
  "seat",
  "airline",
  "hotel",
  "unterkunft",
  "aufenthalt",
  "stay",
  "motel",
  "hostel",
  "resort",
  "pension",
  "gasthof",
  "camping",
  "apartment",
  "ferienwohnung",
  "mietobjekt",
  "zug",
  "bahn",
  "train",
  "rail",
  "mietwagen",
  "rental",
  "kreuzfahrt",
  "cruise",
  "schiff",
  "faehre",
  "ferry",
  "ferries",
  "bus",
  "reise",
  "trip",
  "travel",
  "tour",
  "ticket",
  "eintritt",
  "museum",
  "aktivitaet",
  "activity",
  "experience",
];

const DOMAIN_STEMS = [
  "hotel",
  "inn",
  "motel",
  "resort",
  "camping",
  "travel",
  "tour",
  "reise",
  "cruise",
  "ferr",
  "air",
  "rail",
  "bahn",
  "rent",
  "car",
];

const SUBJECT_RE = new RegExp(SUBJECT_STEMS.join("|"));
const DOMAIN_RE = new RegExp(DOMAIN_STEMS.join("|"));

/** How much of a body the live intake reads for a travel word (the top carries the booking). */
const BODY_SLICE = 4000;

export function hasTravelEvidence(input: {
  subject: string | null;
  from: string | null;
  kind: string | null;
  /** The live intake's body text: a forwarded booking names its travel only there. */
  text?: string | null;
}): boolean {
  if (input.kind) return true;
  if (input.subject && SUBJECT_RE.test(normalizeText(input.subject))) return true;
  if (input.text && SUBJECT_RE.test(normalizeText(input.text.slice(0, BODY_SLICE)))) return true;
  const at = input.from?.lastIndexOf("@") ?? -1;
  const domain = at >= 0 ? input.from!.slice(at + 1).toLowerCase() : "";
  return DOMAIN_RE.test(domain);
}
