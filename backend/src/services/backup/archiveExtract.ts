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
import { createArchiveDecryptor, readArchiveHeader } from "./archiveCrypto";
import { resolveArchiveRecoveryKey } from "./restoreRecoveryKey";

export interface ArchiveDecryption {
  /** The key the archive is decrypted with; null for an old plain archive. */
  decryptKeyHex: string | null;
  /** The fingerprint the encrypted header names; null for a plain archive. */
  headerFingerprint: string | null;
}

/**
 * Which key opens this archive, decided from its header alone:
 * - no header: an old plain archive, restored as before;
 * - this instance's fingerprint: the key in force;
 * - another fingerprint: the pasted recovery key, checked against the header
 *   (RESTORE_RECOVERY_KEY_WRONG and friends), else RESTORE_ARCHIVE_KEY_REQUIRED.
 *   Unlike an old archive, "restore without the key" is no answer here — none
 *   of it could be read.
 */
export async function archiveDecryption(
  archivePath: string,
  recoveryKey: string | undefined
): Promise<ArchiveDecryption> {
  const header = await readArchiveHeader(archivePath);
  if (!header) return { decryptKeyHex: null, headerFingerprint: null };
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
  decryptKeyHex: string | null
): Promise<void> {
  const tar = spawn("tar", ["-xzf", "-", "-C", targetDir], {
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
