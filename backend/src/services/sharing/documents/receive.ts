import fs from "fs";

import type { DbTransaction } from "../../../db";
import type { Document } from "../../../prisma";
import {
  DOCUMENT_FORMATS,
  detectDocumentFormat,
  type DocumentFormat,
} from "../../documents/documentFormats";
import { documentPath, storedNameFor, writeDocumentFile } from "../../documents/documentStore";
import { sanitizeOriginalName } from "../../documents/documentService";
import { targetColumns } from "../../documents/documentLinks";
import type { DocumentFactField } from "../facts";
import { documentQuotaBytes } from "./limits";
import { readStaged, refuse } from "./stage";

/**
 * The receiver's own document for a shared one (2026-11-29), inside the confirming transaction:
 *
 * 1. one it already holds with the same bytes (same sha256) is used — no second copy, no quota;
 * 2. bytes already on this server (another account here holds the same content: the store names
 *    files by content) are named by a new row — the local case, without a network hop;
 * 3. else the bytes quarantined by `transfer.ts` before this transaction become the file;
 * 4. else the confirmation is refused (`SHARE_DOCUMENT_UNAVAILABLE`) and nothing is written.
 *
 * A new row counts against the receiver's storage quota; over it, the whole confirmation is
 * refused (`SHARE_DOCUMENT_QUOTA`) and rolls back.
 */
type Facts = Pick<Document, DocumentFactField>;

async function assertQuota(c: DbTransaction, userId: string, add: number): Promise<void> {
  const quota = documentQuotaBytes();
  if (quota === null) return;
  const used = await c.document.aggregate({ where: { userId }, _sum: { sizeBytes: true } });
  if ((used._sum.sizeBytes ?? 0) + add > quota)
    throw refuse("SHARE_DOCUMENT_QUOTA", 413, "Storage quota exceeded");
}

const formatOf = (f: string): DocumentFormat =>
  (DOCUMENT_FORMATS as readonly string[]).includes(f) ? (f as DocumentFormat) : "pdf";

export async function receiverDocument(
  c: DbTransaction,
  userId: string,
  facts: Facts
): Promise<string> {
  const own = await c.document.findFirst({
    where: { userId, sha256: facts.sha256 },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (own) return own.id;
  await assertQuota(c, userId, facts.sizeBytes);
  const local = await c.document.findFirst({
    where: { sha256: facts.sha256 },
    select: { storedName: true, pageCount: true },
  });
  let storedName: string;
  let pageCount: number | null = null;
  if (local && fs.existsSync(documentPath(local.storedName))) {
    storedName = local.storedName;
    pageCount = local.pageCount;
  } else {
    const bytes = await readStaged(userId, facts.sha256);
    if (!bytes) throw refuse("SHARE_DOCUMENT_UNAVAILABLE", 409, "Document bytes not available");
    const detected = detectDocumentFormat(bytes, facts.originalName ?? undefined, facts.mimetype);
    if (!detected || detected.format !== formatOf(facts.format))
      throw refuse("SHARE_DOCUMENT_TYPE_REFUSED", 415, "Document type refused");
    storedName = storedNameFor(facts.sha256, detected.extension);
    // On a rollback the caller releases it again (`transfer.ts`): no row names it then.
    await writeDocumentFile(storedName, bytes);
  }
  const row = await c.document.create({
    data: {
      userId,
      storedName,
      originalName: sanitizeOriginalName(facts.originalName ?? undefined),
      mimetype: facts.mimetype,
      sizeBytes: facts.sizeBytes,
      sha256: facts.sha256,
      pageCount,
      format: formatOf(facts.format),
      kind: facts.kind,
      issuedOn: facts.issuedOn ? new Date(facts.issuedOn) : null,
      source: "shared",
      ...targetColumns(null),
      unlinkedAt: new Date(),
    },
    select: { id: true },
  });
  return row.id;
}
