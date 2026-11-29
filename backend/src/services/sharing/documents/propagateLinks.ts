import type { DbTransaction } from "../../../db";
import {
  propagateDeletes,
  propagateWrites,
  shareSnapshots,
  type ShareSnapshot,
} from "../propagate";

/**
 * Propagation for documents (2026-11-29). A document's links are written by several helpers
 * (`documents/documentLinks.ts`, `documentEntryLinks.ts`), each inside a transaction that holds the
 * document's lock. Their public entry points take a snapshot of the document's links first
 * (`documentShareBefore`) and hand it here after writing: a new link on a shared trip is keyed and
 * offered to the others, a moved one updates their copies, a removed one is reported (their copies
 * stay — deleting is only reported).
 */
export async function documentShareBefore(
  tx: DbTransaction,
  documentIds: readonly string[]
): Promise<Map<string, ShareSnapshot>> {
  if (documentIds.length === 0) return new Map();
  const links = await tx.documentLink.findMany({
    where: { documentId: { in: [...documentIds] } },
    select: { id: true },
  });
  return shareSnapshots(
    tx,
    "document",
    links.map((l) => l.id)
  );
}

export async function propagateDocumentLinks(
  tx: DbTransaction,
  documentIds: readonly string[],
  before: Map<string, ShareSnapshot>
): Promise<void> {
  if (documentIds.length === 0) return;
  const docs = await tx.document.findMany({
    where: { id: { in: [...documentIds] } },
    select: { id: true, userId: true, links: { select: { id: true } } },
  });
  const now = new Set<string>();
  for (const doc of docs) {
    const ids = doc.links.map((l) => l.id);
    ids.forEach((id) => now.add(id));
    await propagateWrites(tx, doc.userId, "document", ids, before);
  }
  const gone = [...before.values()].filter((s) => !now.has(s.id));
  for (const owner of new Set(gone.map((s) => s.userId)))
    await propagateDeletes(
      tx,
      owner,
      gone.filter((s) => s.userId === owner)
    );
}
