import fs from "fs";

import { prisma } from "../../../db";
import logger from "../../../utils/logger";
import { documentPath } from "../../documents/documentStore";
import { renderEmlAsText } from "../../documents/emlPreview";
import { extractTextFromPdf } from "../../pdfParser";

/**
 * Rung 1 of the legacy-flight evidence (owner, 2026-12-13): the original documents filed on a
 * flight name its clock. Their text is read again — the stored parse is not kept — and every
 * clock time printed next to the flight number is collected; the card compares those with the
 * two readings of the stored value. Only text formats are read (pdf, eml, pasted text); an image
 * or an unreadable file simply adds nothing, and says so in the log.
 */

const MAX_BYTES = 8 * 1024 * 1024;
const WINDOW = 250;
const CLOCK = /\b(?:([01]?\d|2[0-3]):([0-5]\d)|([01]?\d|2[0-3])\.([0-5]\d)\s*Uhr)/g;

/** A mail header line: its clock is when the mail was sent, not when the flight leaves. */
const HEADER_LINE = /^(?:Von|An|Datum|Date|From|To|Gesendet|Sent)\s*:.*$/gim;

/** `HH:MM` clocks printed within a short distance of the flight number; empty when it is absent. */
export function clocksNear(raw: string, flightNumber: string): string[] {
  const text = raw.replace(HEADER_LINE, "");
  const m = /^([A-Za-z0-9]{2})\s*0*(\d{1,4}[A-Za-z]?)$/.exec(flightNumber.trim());
  if (!m) return [];
  const at = new RegExp(`\\b${m[1]}\\s?0*${m[2]}\\b`, "gi");
  const found = new Set<string>();
  for (const hit of text.matchAll(at)) {
    const from = Math.max(0, (hit.index ?? 0) - WINDOW);
    const slice = text.slice(from, (hit.index ?? 0) + hit[0].length + WINDOW);
    for (const c of slice.matchAll(CLOCK)) {
      const [h, min] = c[1] ? [c[1], c[2]] : [c[3], c[4]];
      found.add(`${h.padStart(2, "0")}:${min}`);
    }
  }
  return [...found].sort();
}

async function textOf(storedName: string, format: string): Promise<string | null> {
  if (!["pdf", "eml", "emailText"].includes(format)) return null;
  const bytes = await fs.promises.readFile(documentPath(storedName));
  if (bytes.length > MAX_BYTES) return null;
  if (format === "pdf") return extractTextFromPdf(bytes);
  if (format === "eml") return renderEmlAsText(bytes, "de");
  return bytes.toString("utf8");
}

/** Per flight, the clocks its filed documents print next to its flight number. */
export async function legacyDocumentClocks(
  userId: string,
  flights: ReadonlyArray<{ id: string; flightNumber: string | null }>
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const wanted = flights.filter((f) => f.flightNumber);
  if (wanted.length === 0) return out;
  const links = await prisma.documentLink.findMany({
    where: { flightId: { in: wanted.map((f) => f.id) }, document: { userId } },
    select: { flightId: true, document: { select: { id: true, storedName: true, format: true } } },
  });
  const texts = new Map<string, string | null>();
  for (const l of links) {
    const d = l.document;
    if (texts.has(d.id)) continue;
    try {
      texts.set(d.id, await textOf(d.storedName, d.format));
    } catch (err) {
      logger.warn({ operation: "zone_completion_document_text", documentId: d.id, err });
      texts.set(d.id, null);
    }
  }
  for (const f of wanted) {
    const clocks = new Set<string>();
    for (const l of links.filter((x) => x.flightId === f.id)) {
      const text = texts.get(l.document.id);
      if (text) for (const c of clocksNear(text, f.flightNumber as string)) clocks.add(c);
    }
    out.set(f.id, [...clocks].sort());
  }
  return out;
}
