# Encrypted instance backups

Owner decision 2026-12-04: the whole instance backup is encrypted, not only the
credentials inside it. Answers finding M3 of
`2026-12-04-sources-security-review.md` (the archive on the WebDAV target held
location history, mail originals, documents and password hashes in clear).

## Design

**Key.** The instance recovery key (`services/backup/recoveryKey.ts`) is the
instance encryption key, so a restore needs exactly what it needs today: the
key of the instance that wrote the archive. Each archive gets its own key:

```
archiveKey = HKDF-SHA256(ikm = instance key (32 bytes),
                         salt = 32 random bytes from the header,
                         info = "travstats/backup-archive/v1/aes-256-gcm", 32 bytes)
```

The `info` label separates it from every other secret derived from the
instance key (`deriveInstanceSecret` uses an empty salt and other labels) and
from the column encryption, which uses the raw key.

**Format v1** (`services/backup/archiveCrypto.ts`). The file keeps its name
(`backup-*.tar.gz`, so WebDAV listing, retention, import and checksum files are
untouched); the content is

```
header  = "TSBKENC\0" (8) | version u8 = 1 | chunk size u32 BE | salt (32) | key fingerprint (8)
records = AES-256-GCM(archiveKey, nonce_i, aad = header, plaintext chunk i) || tag (16)
nonce_i = 7 zero bytes | u32 BE i | final flag (0x00, or 0x01 on the last record)
```

- Every chunk but the last carries exactly `chunk size` bytes of the tar.gz
  (default 1 MiB); the last carries 0..chunk size bytes and the final flag.
- The header is the AAD of every record, so a changed header (chunk size,
  salt, fingerprint, version) fails authentication.
- The index in the nonce detects reordering and dropped records; the final
  flag detects truncation at a record boundary and appended data (the record
  read as last no longer authenticates).
- A random 256-bit salt gives every archive a fresh key, so the counter nonce
  never repeats under one key.
- Nothing else is in clear: the metadata (`metadata.json`, counts, instance
  name) is inside the encrypted tar.gz. The fingerprint is the existing
  truncated, domain-separated hash (`encryptionKeyFingerprintFor`), already
  used to match a pasted recovery key.
- Node's built-in `crypto` only; no new dependency.

**Streaming.** Backup: `archiver → encryptor → file` through `stream.pipeline`,
holding at most one chunk. Restore: `file → decryptor → tar -xzf - ` into the
restore temp directory. The decryptor releases a chunk only after its tag
verified, so tar never sees unauthenticated bytes.

**Backup without a key.** If the instance key cannot be read, the backup fails
with `BACKUP_ENCRYPTION_KEY_MISSING` and the failed row says so; there is no
plaintext fallback. A key that exists but is not yet confirmed still encrypts
(the backup is not worse than before); the recovery-key gate keeps asking the
admin to keep it.

**Restore.**

1. Read the header. No magic: a plain file, judged by what the trusted Backup
   ROW (the database, not the file) says about it — the stored expectation:
   - the row says this instance wrote it encrypted (`metadata.archiveFormat =
     "tsbkenc-v1"`, set by `createBackup`): the file was swapped, refused with
     `RESTORE_ARCHIVE_DECRYPT_FAILED`, no flag lets it through. Without this an
     attacker who can write the share replaces the encrypted file with a forged
     plain one and the authentication is bypassed (cryptographic downgrade);
   - the row was imported from the share (`metadata.source = "webdav"`): who
     wrote the file is unknown, refused with `RESTORE_ARCHIVE_UNENCRYPTED` (409)
     until the admin confirms that one archive as a legacy restore
     (`acceptUnencryptedArchive`, warning dialog DE+EN);
   - a local row from before the update: restored as before, no flag
     (read-only compatibility; acceptEncryptionKeyChange still works for those).
2. Fingerprint equals this instance's key: decrypt with it.
3. Otherwise a pasted recovery key is required. Without one:
   `RESTORE_ARCHIVE_KEY_REQUIRED` (409; restoring "without the key" is no longer
   possible, nothing could be read). A pasted key is checked against the header
   fingerprint (`RESTORE_RECOVERY_KEY_WRONG`) before anything is decrypted or
   written, then used both to decrypt and, as today, installed before the dump
   replays.
4. A failed tag, a truncated or extended file, an unknown version or a broken
   header: `RESTORE_ARCHIVE_DECRYPT_FAILED` (400). This happens while unpacking
   into the temp directory, before the preflight, the safety backup and any
   database or upload write; the temp directory is removed.

**Old archives.** Stay as they are and still restore. No "encrypt old backups"
action: re-encrypting means rewriting every local file and every WebDAV copy
plus its checksum, for archives that age out under retention anyway. Not
simple and bounded enough; left out.

**Other paths.** The WebDAV test only lists the share; the upload streams and
checksums the file bytes; neither reads the archive, both work unchanged. There
is no test-restore path.

**The owner must keep the recovery key.** Without it no backup of this instance
can be read at all, not only its credentials.
