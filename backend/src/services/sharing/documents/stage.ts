import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { randomUUID } from "crypto";

import { UPLOADS_ROOT } from "../../../config/uploadDirs";
import { AppError } from "../../../middleware/errorHandler";
import type { Document } from "../../../prisma";
import { sha256Hex } from "../../documents/documentStore";
import { checkDocumentFormat } from "../../documents/documentService";
import { SHARE_DOCUMENT_MAX_BYTES } from "./limits";

/**
 * Quarantine for a shared document's bytes (2026-11-29): `uploads/.share-incoming/<user>/<sha256>`.
 * Outside the document store and the backup, and named only from values this server checked — the
 * account id and a 64-hex hash — never from anything the sender named, so no path can leave it.
 * A file lands here only after its size, its hash and the format checks of an upload passed; it
 * becomes a document only in the confirming transaction (`receive.ts`), and a refusal drops it.
 */
export const INCOMING_DIR = path.join(UPLOADS_ROOT, ".share-incoming");

const SHA256 = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9-]{1,64}$/;

export type StagedFacts = Pick<
  Document,
  "sha256" | "sizeBytes" | "format" | "mimetype" | "originalName"
>;

/** The stable refusal codes a transfer answers with. */
export type TransferRefusal =
  | "SHARE_DOCUMENT_TOO_LARGE"
  | "SHARE_DOCUMENT_TYPE_REFUSED"
  | "SHARE_DOCUMENT_HASH_MISMATCH"
  | "SHARE_DOCUMENT_UNAVAILABLE"
  | "SHARE_DOCUMENT_BUDGET"
  | "SHARE_DOCUMENT_QUOTA";

export const refuse = (code: TransferRefusal, status: number, message: string) =>
  new AppError(message, status, code);

export function stagedPath(userId: string, sha256: string): string {
  if (!ID.test(userId) || !SHA256.test(sha256))
    throw refuse("SHARE_DOCUMENT_HASH_MISMATCH", 422, "Invalid document reference");
  return path.join(INCOMING_DIR, path.basename(userId), path.basename(sha256));
}

export const isStaged = (userId: string, sha256: string): boolean =>
  fs.existsSync(stagedPath(userId, sha256));

/**
 * Check `bytes` against what the share announced and against the upload's own format checks
 * (PDF/images/GPX …, no DTD or entity in XML), then keep them in quarantine. Throws a refusal and
 * keeps nothing on any mismatch.
 */
export async function verifyAndStage(
  userId: string,
  facts: StagedFacts,
  bytes: Buffer
): Promise<void> {
  if (bytes.length > SHARE_DOCUMENT_MAX_BYTES || bytes.length !== facts.sizeBytes)
    throw refuse("SHARE_DOCUMENT_TOO_LARGE", 413, "Document size does not match or is too large");
  if (sha256Hex(bytes) !== facts.sha256)
    throw refuse("SHARE_DOCUMENT_HASH_MISMATCH", 422, "Document content does not match its hash");
  let format: string;
  try {
    format = checkDocumentFormat({
      buffer: bytes,
      originalName: facts.originalName ?? undefined,
      declaredMime: facts.mimetype,
    }).format;
  } catch {
    throw refuse("SHARE_DOCUMENT_TYPE_REFUSED", 415, "Document type refused");
  }
  if (format !== facts.format)
    throw refuse("SHARE_DOCUMENT_TYPE_REFUSED", 415, "Document type does not match");
  const target = stagedPath(userId, facts.sha256);
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${randomUUID()}.part`;
  await fsp.writeFile(tmp, bytes, { flag: "wx" });
  await fsp.rename(tmp, target);
}

export async function readStaged(userId: string, sha256: string): Promise<Buffer | null> {
  try {
    return await fsp.readFile(stagedPath(userId, sha256));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Drop a quarantined file; one already gone is no error. */
export async function dropStaged(userId: string, sha256: string): Promise<void> {
  try {
    await fsp.unlink(stagedPath(userId, sha256));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
