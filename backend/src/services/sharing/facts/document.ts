import type { Document } from "../../../prisma";

/**
 * A shared document's facts (owner, 2026-11-29: documents travel in linked trips). What the
 * receiver is shown before it confirms ("Dokument: Rechnung.pdf (PDF, 230 KB)") and what it checks
 * the bytes against: the name, the format, the size, the content hash, what it is and its date.
 * The entry it is filed with travels as the pseudo-fact `entryRef` (by share key; null = the trip).
 *
 * Private and absent: the owner's note on it, the parse and its payload, the companion it is for,
 * a rental category, the page count (derived again from the bytes).
 */
export const DOCUMENT_FACT_FIELDS = [
  "originalName",
  "format",
  "mimetype",
  "sizeBytes",
  "sha256",
  "kind",
  "issuedOn",
] as const satisfies readonly (keyof Document)[];

export type DocumentFactField = (typeof DOCUMENT_FACT_FIELDS)[number];

/** The facts a receiver may change on its own copy: the bytes, and so their hash, never change. */
export const DOCUMENT_MUTABLE_FIELDS = ["originalName", "kind", "issuedOn"] as const;

export function documentFacts(
  row: Pick<Document, DocumentFactField>
): Pick<Document, DocumentFactField> {
  return {
    originalName: row.originalName,
    format: row.format,
    mimetype: row.mimetype,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    kind: row.kind,
    issuedOn: row.issuedOn,
  };
}
