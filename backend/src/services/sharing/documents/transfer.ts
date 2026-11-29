import fs from "fs";

import { prisma } from "../../../db";
import type { Prisma } from "../../../prisma";
import logger from "../../../utils/logger";
import { exchange } from "../../federation/security";
import { detectDocumentFormat } from "../../documents/documentFormats";
import { documentPath, storedNameFor, writeDocumentFile } from "../../documents/documentStore";
import { releaseDocumentFiles } from "../../documents/documentService";
import { shareDocReplySchema } from "../../../schemas/tripSharePeerResync";
import type { DocumentFactField } from "../facts";
import type { ChangeAuthor } from "../federation/outbound";
import { SHARE_DOC_TRANSPORT, messageHeader } from "../federation/transport";
import { acceptedParties } from "../members";
import { pendingSource } from "../pending/record";
import { typeAllowed } from "../typePrefs";
import { MESSAGE_BYTES, dailyBytes, documentQuotaBytes } from "./limits";
import {
  dropStaged,
  isStaged,
  readStaged,
  refuse,
  verifyAndStage,
  type StagedFacts,
} from "./stage";

/**
 * Bringing a shared document's bytes here before its pending create is confirmed (2026-11-29).
 * Runs BEFORE the confirming transaction — never a network call inside one — and leaves each file
 * it fetched in quarantine (`stage.ts`); the transaction makes it a document (`receive.ts`).
 *
 * - The same bytes held by the person, or by anyone on this server (files are named by content),
 *   need no transfer: the local case copies without a network hop.
 * - Otherwise the bytes are asked for with a signed `share-doc-get` at the server the document came
 *   from, as the person's own pairing there — the address is that pairing's admitted origin, never
 *   anything a message named. The consent and the documents switch are checked here at that moment,
 *   and the other server checks its side before it answers.
 * - Bounded: each file by its format's limit, one confirmation by `MESSAGE_BYTES`, a day by
 *   `dailyBytes()`, the person's storage by the quota — checked before anything is fetched.
 */

type Facts = Pick<Prisma.DocumentGetPayload<object>, DocumentFactField>;
type Item = Prisma.SharePendingItemGetPayload<{ include: { changes: true } }>;

export interface StagedDocument {
  sha256: string;
}

const asObject = (v: Prisma.JsonValue | null | undefined): Prisma.JsonObject =>
  v && typeof v === "object" && !Array.isArray(v) ? v : {};

function authorOf(item: Item): ChangeAuthor | null {
  const a = asObject(item.author);
  if (a.kind === "user" && typeof a.id === "string") return { kind: "user", id: a.id };
  if (a.kind === "remote" && typeof a.origin === "string")
    return {
      kind: "remote",
      pairingId: typeof a.pairingId === "string" ? a.pairingId : null,
      displayName: typeof a.displayName === "string" ? a.displayName : "",
      origin: a.origin,
      ...(typeof a.via === "string" ? { via: a.via } : {}),
      ...(typeof a.ref === "string" ? { ref: a.ref } : {}),
    };
  return null;
}

/** Whether the person holds these bytes already (their own document, or quarantined for them). */
async function heldByPerson(userId: string, sha256: string): Promise<boolean> {
  if (await prisma.document.findFirst({ where: { userId, sha256 }, select: { id: true } }))
    return true;
  return isStaged(userId, sha256);
}

/**
 * A sender on this server: the bytes are read from the SENDER's own document with that hash — the
 * local case, without a network hop — and checked like fetched ones. Never another account's.
 */
async function copyLocal(userId: string, senderId: string, facts: Facts): Promise<void> {
  const own = await prisma.document.findFirst({
    where: { userId: senderId, sha256: facts.sha256 },
    select: { storedName: true },
  });
  if (!own || !fs.existsSync(documentPath(own.storedName)))
    throw refuse("SHARE_DOCUMENT_UNAVAILABLE", 409, "Document no longer on this server");
  const bytes = await fs.promises.readFile(documentPath(own.storedName));
  await verifyAndStage(userId, facts as StagedFacts, bytes);
}

/**
 * One document confirmation per account at a time — prepare, transaction and settle — so two
 * confirmations cannot both pass one budget before either commits (security review 2026-11-29).
 */
const preparing = new Map<string, Promise<unknown>>();
export async function oneAtATime<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const before = preparing.get(userId) ?? Promise.resolve();
  const run = before.catch(() => undefined).then(fn);
  const settled = run.catch(() => undefined);
  preparing.set(userId, settled);
  try {
    return await run;
  } finally {
    if (preparing.get(userId) === settled) preparing.delete(userId);
  }
}

async function assertBudgets(userId: string, adding: number): Promise<void> {
  if (adding > MESSAGE_BYTES)
    throw refuse("SHARE_DOCUMENT_BUDGET", 429, "Too many document bytes in one confirmation");
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const today = await prisma.document.aggregate({
    where: { userId, source: "shared", createdAt: { gte: since } },
    _sum: { sizeBytes: true },
  });
  if ((today._sum.sizeBytes ?? 0) + adding > dailyBytes())
    throw refuse("SHARE_DOCUMENT_BUDGET", 429, "Daily document transfer budget reached");
  const quota = documentQuotaBytes();
  if (quota === null) return;
  const used = await prisma.document.aggregate({ where: { userId }, _sum: { sizeBytes: true } });
  if ((used._sum.sizeBytes ?? 0) + adding > quota)
    throw refuse("SHARE_DOCUMENT_QUOTA", 413, "Storage quota exceeded");
}

/** The person's pairing the document came through: the author's own, else one at the relaying server. */
async function pairingFor(
  userId: string,
  groupId: string,
  author: ChangeAuthor & { kind: "remote" }
) {
  if (author.pairingId) {
    const own = await prisma.remoteShareAccount.findFirst({
      where: { id: author.pairingId, userId },
    });
    if (own) return own;
  }
  return prisma.remoteShareAccount.findFirst({
    where: {
      userId,
      origin: author.via ?? author.origin,
      memberships: { some: { groupId } },
    },
    orderBy: { createdAt: "asc" },
  });
}

async function fetchRemote(
  userId: string,
  groupId: string,
  author: ChangeAuthor & { kind: "remote" },
  shareKey: string,
  facts: Facts
): Promise<void> {
  const [pairing, group] = await Promise.all([
    pairingFor(userId, groupId, author),
    prisma.tripShareGroup.findUnique({ where: { id: groupId }, select: { federatedRef: true } }),
  ]);
  if (!pairing || !group?.federatedRef)
    throw refuse("SHARE_DOCUMENT_UNAVAILABLE", 409, "No way to reach the document's server");
  const consenting = await acceptedParties(prisma, { kind: "user", id: userId }, [
    { kind: "remote", id: pairing.id },
  ]);
  if (consenting.size === 0)
    throw refuse("SHARE_DOCUMENT_UNAVAILABLE", 409, "Sharing with that person has ended");
  let raw: unknown;
  try {
    raw = await exchange(
      pairing.origin,
      {
        kind: "share-doc-get",
        ...messageHeader(),
        groupRef: group.federatedRef,
        from: pairing.localChannel,
        to: pairing.channel,
        shareKey,
        sha256: facts.sha256,
      },
      SHARE_DOC_TRANSPORT
    );
  } catch (error) {
    logger.warn(
      { operation: "share_document_fetch_failed", err: error },
      "A shared document could not be fetched from its server"
    );
    throw refuse("SHARE_DOCUMENT_UNAVAILABLE", 409, "The document's server did not answer");
  }
  const reply = shareDocReplySchema.parse(raw);
  if (reply.status !== "ok")
    throw refuse("SHARE_DOCUMENT_UNAVAILABLE", 409, `Document not available (${reply.status})`);
  if (reply.sha256 !== facts.sha256)
    throw refuse("SHARE_DOCUMENT_HASH_MISMATCH", 422, "Document content does not match its hash");
  await verifyAndStage(userId, facts as StagedFacts, Buffer.from(reply.dataBase64, "base64"));
}

/**
 * Bring the bytes of the document creates this apply will take (`changeIds`, or all) into
 * quarantine. Throws a refusal — and keeps nothing it fetched — when one cannot be had.
 */
export async function prepareDocuments(
  userId: string,
  itemId: string,
  changeIds?: readonly string[]
): Promise<StagedDocument[]> {
  const item = await prisma.sharePendingItem.findFirst({
    where: { id: itemId, userId, handledAt: null },
    include: { changes: true },
  });
  if (!item) return [];
  const rows = item.changes.filter(
    (r) =>
      r.kind === "create" && r.entityType === "document" && (!changeIds || changeIds.includes(r.id))
  );
  if (rows.length === 0) return [];
  const author = authorOf(item);
  const todo: { shareKey: string; facts: Facts }[] = [];
  for (const row of rows) {
    const facts = pendingSource(row).facts as unknown as Facts;
    // The switch, at this moment, on this side: off withholds (the other side checks its own).
    if (!author || !(await typeAllowed(prisma, "document", author, userId)))
      throw refuse("SHARE_DOCUMENT_UNAVAILABLE", 409, "Documents are switched off for this person");
    if (!(await heldByPerson(userId, facts.sha256))) todo.push({ shareKey: row.entityKey, facts });
  }
  if (todo.length === 0 || !author) return [];
  {
    await assertBudgets(
      userId,
      todo.reduce((n, t) => n + t.facts.sizeBytes, 0)
    );
    const staged: StagedDocument[] = [];
    try {
      for (const t of todo) {
        if (author.kind === "user") await copyLocal(userId, author.id, t.facts);
        else await fetchRemote(userId, item.groupId, author, t.shareKey, t.facts);
        staged.push({ sha256: t.facts.sha256 });
      }
    } catch (error) {
      await settleStaged(userId, staged, false);
      throw error;
    }
    return staged;
  }
}

/**
 * After the confirming transaction: quarantine is emptied. When it rolled back, a file it had
 * already written into the store is released again — no row names it. When it committed, the file
 * is written once more (a no-op when present): a rollback elsewhere may have released the same
 * content between this write and the commit, as `createDocument` guards against too.
 */
export async function settleStaged(
  userId: string,
  staged: readonly StagedDocument[],
  committed: boolean
): Promise<void> {
  for (const s of staged) {
    const bytes = await readStaged(userId, s.sha256);
    const detected = bytes ? detectDocumentFormat(bytes, undefined, undefined) : null;
    if (bytes && detected) {
      const name = storedNameFor(s.sha256, detected.extension);
      if (committed) await writeDocumentFile(name, bytes);
      else await releaseDocumentFiles([name]);
    }
    await dropStaged(userId, s.sha256);
  }
}
