/**
 * Unpacking a backup archive into the restore temp directory — the encrypted
 * format (`archiveCrypto.ts`) and the older plain tar.gz alike.
 *
 * Everything here happens BEFORE the restore preflight, the safety backup and
 * any database or upload write, so a refused key or a damaged archive costs
 * nothing but the temp directory the caller removes.
 */
import { spawn } from "child_process";
import * as fs from "fs";
import { pipeline } from "stream/promises";

import { AppError } from "../../middleware/errorHandler";
import { activeEncryptionKeyHex } from "../../utils/encryptionKey";
import { encryptionKeyFingerprint } from "../../utils/encryption";
import {
  ARCHIVE_FORMAT_METADATA_KEY,
  ENCRYPTED_ARCHIVE_FORMAT,
  archiveDecryptFailed,
  createArchiveDecryptor,
  readArchiveHeader,
} from "./archiveCrypto";
import { resolveArchiveRecoveryKey } from "./restoreRecoveryKey";

export interface ArchiveDecryption {
  /** The key the archive is decrypted with; null for an old plain archive. */
  decryptKeyHex: string | null;
  /** The fingerprint the encrypted header names; null for a plain archive. */
  headerFingerprint: string | null;
}

/**
 * Which key opens this archive, decided from its header alone:
 * - no header: refused when the row says this instance wrote it encrypted
 *   (a swap); refused for a row imported from the share unless the admin
 *   confirmed this archive (`acceptUnencrypted`); else an old local archive,
 *   restored as before;
 * - this instance's fingerprint: the key in force;
 * - another fingerprint: the pasted recovery key, checked against the header
 *   (RESTORE_RECOVERY_KEY_WRONG and friends), else RESTORE_ARCHIVE_KEY_REQUIRED.
 *   Unlike an old archive, "restore without the key" is no answer here — none
 *   of it could be read.
 */
/** What the trusted Backup ROW says about the archive file (`plainArchivePolicy`). */
export interface PlainArchivePolicy {
  /** This instance wrote the archive encrypted: a plain file is a swap. */
  expectEncrypted: boolean;
  /** The row came from the share (cloud import): who wrote a plain file is unknown. */
  importedFromShare: boolean;
  /** The admin confirmed this one plain archive as a legacy restore. */
  acceptUnencrypted: boolean;
}

/** The policy for a Backup row, read from its metadata (the database), never from the file. */
export function plainArchivePolicy(
  metadata: unknown,
  acceptUnencrypted: boolean | undefined
): PlainArchivePolicy {
  const meta =
    typeof metadata === "object" && metadata !== null ? (metadata as Record<string, unknown>) : {};
  return {
    expectEncrypted: meta[ARCHIVE_FORMAT_METADATA_KEY] === ENCRYPTED_ARCHIVE_FORMAT,
    importedFromShare: meta.source === "webdav",
    acceptUnencrypted: acceptUnencrypted === true,
  };
}

export async function archiveDecryption(
  archivePath: string,
  recoveryKey: string | undefined,
  policy: PlainArchivePolicy = {
    expectEncrypted: false,
    importedFromShare: false,
    acceptUnencrypted: false,
  }
): Promise<ArchiveDecryption> {
  const header = await readArchiveHeader(archivePath);
  if (!header) {
    // This instance encrypted the archive (its row says so): a plain file in
    // its place was swapped, not written here. No flag lets that through.
    if (policy.expectEncrypted) throw archiveDecryptFailed("this backup was written encrypted");
    // From the share and plain: only as a legacy restore the admin confirmed.
    if (policy.importedFromShare && !policy.acceptUnencrypted) {
      throw new AppError(
        "This backup from the WebDAV share is not encrypted, so nothing proves who wrote it. " +
          "Confirm it as an old, unencrypted backup to restore it. Nothing was restored.",
        409,
        "RESTORE_ARCHIVE_UNENCRYPTED"
      );
    }
    // A local row from before encryption: restored as before.
    return { decryptKeyHex: null, headerFingerprint: null };
  }
  if (header.fingerprint === encryptionKeyFingerprint()) {
    return { decryptKeyHex: activeEncryptionKeyHex(), headerFingerprint: header.fingerprint };
  }
  if (recoveryKey === undefined) {
    throw new AppError(
      "This backup is encrypted with the recovery key of the instance that wrote it. " +
        "Enter that recovery key to restore it. Nothing was restored.",
      409,
      "RESTORE_ARCHIVE_KEY_REQUIRED"
    );
  }
  return {
    decryptKeyHex: resolveArchiveRecoveryKey(recoveryKey, header.fingerprint),
    headerFingerprint: header.fingerprint,
  };
}

/**
 * Stream the archive (through the decryptor when encrypted) into
 * `tar -xzf -` in `targetDir`. A failed verification is the error, not tar's
 * complaint about the stream it was cut off from.
 */
export async function extractBackupArchive(
  archivePath: string,
  targetDir: string,
  decryptKeyHex: string | null,
  /** Only tests pass another: a tar that cannot start must fail the restore, not the process. */
  tarCommand = "tar"
): Promise<void> {
  const tar = spawn(tarCommand, ["-xzf", "-", "-C", targetDir], {
    stdio: ["pipe", "ignore", "pipe"],
  });
  let stderr = "";
  tar.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    tar.on("close", resolve);
    tar.on("error", reject);
  });
  // Awaited below, after the stream; without a handler now, a tar that fails to
  // spawn rejects unobserved meanwhile and takes the process down.
  exited.catch(() => undefined);

  const source = fs.createReadStream(archivePath);
  let streamError: unknown = null;
  try {
    if (decryptKeyHex) {
      await pipeline(source, createArchiveDecryptor(decryptKeyHex), tar.stdin);
    } else {
      await pipeline(source, tar.stdin);
    }
  } catch (error) {
    streamError = error;
    tar.kill();
  }
  // A tar that could not start at all (ENOENT) rejects here: that is the cause.
  const code = await exited;
  if (streamError instanceof AppError) throw streamError;
  if (code !== 0) {
    const detail = stderr.trim().split("\n").slice(0, 3).join("; ");
    throw new Error(`tar extraction failed with code ${code}${detail ? `: ${detail}` : ""}`);
  }
  if (streamError) throw streamError;
}
