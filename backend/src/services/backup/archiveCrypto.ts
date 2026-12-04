/**
 * Authenticated streaming encryption of the instance backup archive (owner
 * decision 2026-12-04, finding M3 of the 2026-12-04 sources security review:
 * the archive on the WebDAV share held every account's location history, mail
 * originals, documents and password hashes in clear).
 *
 * Format v1 — design in `docs/superpowers/specs/2026-12-04-backup-encryption.md`:
 *
 *   header  = "TSBKENC\0" | version u8 | chunk size u32 BE | salt (32) | key fingerprint (8)
 *   records = AES-256-GCM(archiveKey, nonce_i, aad = header, chunk i) || tag (16)
 *   nonce_i = 7 zero bytes | u32 BE i | final flag (1 on the last record)
 *   archiveKey = HKDF-SHA256(instance key, salt, ARCHIVE_KEY_INFO)
 *
 * The header is the AAD of every record (a changed header fails), the index in
 * the nonce catches reordered or dropped records, and the final flag catches a
 * file cut at a record boundary or extended past its end. The salt gives every
 * archive its own key, so the counter nonce never repeats under one key.
 *
 * Both directions stream and hold at most one chunk plus one incoming buffer.
 * The decryptor releases a chunk only after its tag verified, so whatever
 * reads its output (tar) never sees bytes nobody authenticated.
 *
 * The instance key is the recovery key; it never reaches a log line or an
 * error body from here.
 */
import * as crypto from "crypto";
import * as fs from "fs";
import { Transform, type TransformCallback } from "stream";

import { AppError } from "../../middleware/errorHandler";
import { encryptionKeyFingerprintFor } from "../../utils/encryption";
import { activeEncryptionKeyHex } from "../../utils/encryptionKey";

/**
 * Recorded in the Backup ROW's metadata (the database, which an attacker on the
 * share cannot edit) for every archive this instance encrypted. A restore of
 * such a row refuses a file without the header: otherwise swapping the
 * encrypted file on the share for a forged plain tar.gz would bypass the
 * authentication altogether. Rows without it (written before encryption, or
 * imported from the share) keep the read-only plain compatibility.
 */
export const ARCHIVE_FORMAT_METADATA_KEY = "archiveFormat";
export const ENCRYPTED_ARCHIVE_FORMAT = "tsbkenc-v1";

export const ARCHIVE_MAGIC = Buffer.from("TSBKENC\0", "latin1");
export const ARCHIVE_FORMAT_VERSION = 1;
/** Plaintext bytes per record. 1 MiB: few records, small memory. */
export const DEFAULT_ARCHIVE_CHUNK_SIZE = 1024 * 1024;
/** A header naming a chunk size outside this range is refused, so a forged
 *  header cannot make the reader buffer gigabytes. */
export const MIN_ARCHIVE_CHUNK_SIZE = 16;
export const MAX_ARCHIVE_CHUNK_SIZE = 16 * 1024 * 1024;

const SALT_LENGTH = 32;
const FINGERPRINT_LENGTH = 8;
const TAG_LENGTH = 16;
const NONCE_LENGTH = 12;
export const ARCHIVE_HEADER_LENGTH =
  ARCHIVE_MAGIC.length + 1 + 4 + SALT_LENGTH + FINGERPRINT_LENGTH;
/** Separates the archive key from every other secret derived from the instance key. */
const ARCHIVE_KEY_INFO = "travstats/backup-archive/v1/aes-256-gcm";
const CIPHER = "aes-256-gcm";
const MAX_RECORDS = 2 ** 32;

export interface ArchiveHeader {
  version: number;
  chunkSize: number;
  salt: Buffer;
  /** Hex, as `encryptionKeyFingerprintFor` returns it. */
  fingerprint: string;
  /** The header bytes exactly as stored: the AAD of every record. */
  raw: Buffer;
}

/** A damaged, truncated, reordered or forged archive, or one this version cannot read. */
export function archiveDecryptFailed(detail: string): AppError {
  return new AppError(
    `This backup archive cannot be decrypted (${detail}). It is damaged or was changed. Nothing was restored.`,
    400,
    "RESTORE_ARCHIVE_DECRYPT_FAILED"
  );
}

/**
 * The key a new backup is encrypted under: the instance key now in force.
 * A backup never falls back to plaintext — without a usable key it fails with
 * BACKUP_ENCRYPTION_KEY_MISSING, which the failed row and the job both show.
 */
export function backupEncryptionKeyHex(): string {
  try {
    return activeEncryptionKeyHex();
  } catch {
    throw new AppError(
      "The instance recovery key cannot be read, so the backup cannot be encrypted. No backup was written.",
      500,
      "BACKUP_ENCRYPTION_KEY_MISSING"
    );
  }
}

function assertKeyHex(keyHex: string): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) throw new Error("instance key must be 64 hex characters");
  return Buffer.from(keyHex, "hex");
}

function deriveArchiveKey(keyHex: string, salt: Buffer): Buffer {
  return Buffer.from(crypto.hkdfSync("sha256", assertKeyHex(keyHex), salt, ARCHIVE_KEY_INFO, 32));
}

function nonceFor(index: number, final: boolean): Buffer {
  const nonce = Buffer.alloc(NONCE_LENGTH);
  nonce.writeUInt32BE(index, 7);
  nonce[11] = final ? 1 : 0;
  return nonce;
}

function buildHeader(chunkSize: number, salt: Buffer, fingerprintHex: string): Buffer {
  const header = Buffer.alloc(ARCHIVE_HEADER_LENGTH);
  ARCHIVE_MAGIC.copy(header, 0);
  let offset = ARCHIVE_MAGIC.length;
  header[offset] = ARCHIVE_FORMAT_VERSION;
  offset += 1;
  header.writeUInt32BE(chunkSize, offset);
  offset += 4;
  salt.copy(header, offset);
  offset += SALT_LENGTH;
  Buffer.from(fingerprintHex, "hex").copy(header, offset);
  return header;
}

/** Does this buffer start with the magic? (Old archives start with gzip's 1f 8b.) */
export function hasArchiveMagic(head: Buffer): boolean {
  return (
    head.length >= ARCHIVE_MAGIC.length &&
    head.subarray(0, ARCHIVE_MAGIC.length).equals(ARCHIVE_MAGIC)
  );
}

/**
 * Parse a header. Throws RESTORE_ARCHIVE_DECRYPT_FAILED for a header that is
 * short, of an unknown version or names an impossible chunk size; the caller
 * has already established the magic.
 */
export function parseArchiveHeader(head: Buffer): ArchiveHeader {
  if (head.length < ARCHIVE_HEADER_LENGTH) throw archiveDecryptFailed("header cut short");
  if (!hasArchiveMagic(head)) throw archiveDecryptFailed("not an encrypted archive");
  let offset = ARCHIVE_MAGIC.length;
  const version = head[offset];
  offset += 1;
  if (version !== ARCHIVE_FORMAT_VERSION) {
    throw archiveDecryptFailed(`format version ${version} is not known to this version`);
  }
  const chunkSize = head.readUInt32BE(offset);
  offset += 4;
  if (chunkSize < MIN_ARCHIVE_CHUNK_SIZE || chunkSize > MAX_ARCHIVE_CHUNK_SIZE) {
    throw archiveDecryptFailed("invalid chunk size");
  }
  const salt = Buffer.from(head.subarray(offset, offset + SALT_LENGTH));
  offset += SALT_LENGTH;
  const fingerprint = head.subarray(offset, offset + FINGERPRINT_LENGTH).toString("hex");
  return {
    version,
    chunkSize,
    salt,
    fingerprint,
    raw: Buffer.from(head.subarray(0, ARCHIVE_HEADER_LENGTH)),
  };
}

/**
 * The header of an encrypted archive file, or null for an old plain archive.
 * Reads only the first bytes, so a refused restore costs no decryption.
 */
export async function readArchiveHeader(filePath: string): Promise<ArchiveHeader | null> {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const head = Buffer.alloc(ARCHIVE_HEADER_LENGTH);
    const { bytesRead } = await handle.read(head, 0, ARCHIVE_HEADER_LENGTH, 0);
    const read = head.subarray(0, bytesRead);
    if (!hasArchiveMagic(read)) return null;
    return parseArchiveHeader(read);
  } finally {
    await handle.close();
  }
}

/** Collects incoming buffers without concatenating on every write. */
class ByteQueue {
  private parts: Buffer[] = [];
  length = 0;

  push(part: Buffer): void {
    if (part.length === 0) return;
    this.parts.push(part);
    this.length += part.length;
  }

  take(count: number): Buffer {
    const out = Buffer.allocUnsafe(count);
    let filled = 0;
    while (filled < count) {
      const head = this.parts[0];
      const need = count - filled;
      if (head.length <= need) {
        head.copy(out, filled);
        filled += head.length;
        this.parts.shift();
      } else {
        head.copy(out, filled, 0, need);
        this.parts[0] = head.subarray(need);
        filled += need;
      }
    }
    this.length -= count;
    return out;
  }
}

export interface EncryptorOptions {
  /** The instance key (64 hex characters). */
  keyHex: string;
  chunkSize?: number;
}

/** A Transform that turns a byte stream into an encrypted archive (header first). */
export function createArchiveEncryptor(options: EncryptorOptions): Transform {
  const chunkSize = options.chunkSize ?? DEFAULT_ARCHIVE_CHUNK_SIZE;
  if (chunkSize < MIN_ARCHIVE_CHUNK_SIZE || chunkSize > MAX_ARCHIVE_CHUNK_SIZE) {
    throw new Error("invalid archive chunk size");
  }
  const salt = crypto.randomBytes(SALT_LENGTH);
  const key = deriveArchiveKey(options.keyHex, salt);
  const header = buildHeader(chunkSize, salt, encryptionKeyFingerprintFor(options.keyHex));
  const queue = new ByteQueue();
  let index = 0;
  let headerSent = false;

  const seal = (plain: Buffer, final: boolean): Buffer => {
    if (index >= MAX_RECORDS) throw new Error("backup archive too large for format v1");
    const cipher = crypto.createCipheriv(CIPHER, key, nonceFor(index, final));
    cipher.setAAD(header);
    const body = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    index += 1;
    return body;
  };

  const sendHeader = (stream: Transform): void => {
    if (headerSent) return;
    headerSent = true;
    stream.push(header);
  };

  return new Transform({
    transform(chunk: Buffer, _encoding, callback: TransformCallback) {
      try {
        sendHeader(this);
        queue.push(chunk);
        // Strictly greater: the record that ends the stream must still be
        // held back, because only flush knows it is the last one.
        while (queue.length > chunkSize) this.push(seal(queue.take(chunkSize), false));
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
    flush(callback: TransformCallback) {
      try {
        sendHeader(this);
        this.push(seal(queue.take(queue.length), true));
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
  });
}

/**
 * A Transform that reads an encrypted archive and yields the verified
 * plaintext. `keyHex` must be the key whose fingerprint the header names; the
 * caller checks that first (a wrong key would fail here too, but as "damaged").
 * Every failure is RESTORE_ARCHIVE_DECRYPT_FAILED.
 */
export function createArchiveDecryptor(keyHex: string): Transform {
  const queue = new ByteQueue();
  let header: ArchiveHeader | null = null;
  let key: Buffer | null = null;
  let index = 0;
  let recordSize = 0;

  const open = (record: Buffer, final: boolean): Buffer => {
    if (!header || !key) throw archiveDecryptFailed("header missing");
    if (index >= MAX_RECORDS) throw archiveDecryptFailed("too many records");
    if (record.length < TAG_LENGTH) throw archiveDecryptFailed("archive cut short");
    const decipher = crypto.createDecipheriv(CIPHER, key, nonceFor(index, final));
    decipher.setAAD(header.raw);
    decipher.setAuthTag(record.subarray(record.length - TAG_LENGTH));
    try {
      const plain = Buffer.concat([
        decipher.update(record.subarray(0, record.length - TAG_LENGTH)),
        decipher.final(),
      ]);
      index += 1;
      return plain;
    } catch {
      throw archiveDecryptFailed(
        final
          ? `last part ${index + 1} failed verification or the archive was cut short`
          : `part ${index + 1} failed verification`
      );
    }
  };

  const readHeader = (): boolean => {
    if (header) return true;
    if (queue.length < ARCHIVE_HEADER_LENGTH) return false;
    header = parseArchiveHeader(queue.take(ARCHIVE_HEADER_LENGTH));
    if (encryptionKeyFingerprintFor(keyHex) !== header.fingerprint) {
      throw archiveDecryptFailed("the key does not match this archive");
    }
    key = deriveArchiveKey(keyHex, header.salt);
    recordSize = header.chunkSize + TAG_LENGTH;
    return true;
  };

  return new Transform({
    transform(chunk: Buffer, _encoding, callback: TransformCallback) {
      try {
        queue.push(chunk);
        if (readHeader()) {
          // A full record followed by at least one more byte is not the last one.
          while (queue.length > recordSize) this.push(open(queue.take(recordSize), false));
        }
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
    flush(callback: TransformCallback) {
      try {
        if (!readHeader()) throw archiveDecryptFailed("header cut short");
        this.push(open(queue.take(queue.length), true));
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
  });
}
