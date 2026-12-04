import * as fs from "fs";
import * as path from "path";
import logger from "../../utils/logger";

export interface ExistingBackupRecord {
  id: string;
  backupPath: string;
  dbBackupPath: string;
  filesBackupPath: string;
}

export interface BackupOptions {
  type?: "full" | "partial";
  retentionDays?: number;
  /** Made by the backup schedule; only such archives are pruned by retention. */
  scheduled?: boolean;
  /** When provided, skip creating a new DB record and use this pre-created one. */
  existingRecord?: ExistingBackupRecord;
}

export interface RestoreOptions {
  scope: "full" | "database" | "files";
  createBackupBefore?: boolean;
  targetDatabaseUrl?: string;
  /**
   * The caller has been told that the archive's encrypted values were written
   * with a different instance key and cannot be read here, and wants the
   * restore anyway. Without it such a restore is refused before it writes —
   * see `inspectRestoreArchive` in backupRestore.ts.
   */
  acceptEncryptionKeyChange?: boolean;
  /**
   * The recovery key of the instance that wrote the archive, pasted by the
   * admin after a RESTORE_ENCRYPTION_KEY_MISMATCH. Checked against the
   * archive's fingerprint and installed as this instance's key before the
   * dump replays (restoreRecoveryKey.ts). Never logged.
   */
  recoveryKey?: string;
  /**
   * The admin confirmed that THIS archive, imported from the share and not
   * encrypted, may be restored as a legacy archive. Without it such an archive
   * is refused (RESTORE_ARCHIVE_UNENCRYPTED): a plain file on the share proves
   * nothing about who wrote it. See `archiveDecryption` in archiveExtract.ts.
   */
  acceptUnencryptedArchive?: boolean;
  /** The admin who asked for the restore — named in the audit line of a key replacement. */
  requestedBy?: string;
}

/**
 * The `metadata.json` key naming the encryption key a dump was written with.
 *
 * Declared here rather than in either half, because `backupFiles.ts` writes it
 * and `backupRestore.ts` reads it, and a spelling that drifts would turn the
 * mismatch check into a check that never fires.
 */
export const ENCRYPTION_FINGERPRINT_KEY = "encryptionKeyFingerprint";

// Use BACKUP_PATH from environment if set (e.g., in Docker: /app/data/backups)
// Otherwise use a platform-appropriate default
export const BACKUP_BASE_DIR =
  process.env.BACKUP_PATH ||
  (process.platform === "win32"
    ? path.join(process.cwd(), "data", "backups")
    : "/app/data/backups");
export const RETENTION_DAYS = parseInt(process.env.BACKUP_RETENTION_DAYS || "30", 10);
export const DOCKER_DB_CONTAINER = process.env.DOCKER_DB_CONTAINER || "travstats-db";

// Ensure backup directory exists
// Wrap in try-catch to prevent startup failures if permissions are missing
try {
  if (!fs.existsSync(BACKUP_BASE_DIR)) {
    fs.mkdirSync(BACKUP_BASE_DIR, { recursive: true });
    logger.info({
      operation: "backup_dir_created",
      message: `Created backup directory: ${BACKUP_BASE_DIR}`,
      context: { directory: BACKUP_BASE_DIR },
    });
  }
} catch (error: unknown) {
  // Log warning but don't prevent startup - directory will be created on first backup attempt
  const errorMsg = error instanceof Error ? error.message : "Unknown error";
  logger.warn({
    operation: "backup_dir_creation_warning",
    message: `Could not create backup directory ${BACKUP_BASE_DIR}: ${errorMsg}`,
  });
  logger.warn({
    operation: "backup_dir_creation_warning",
    message: "Backups may fail until directory permissions are fixed",
  });
  logger.warn({
    operation: "backup_dir_creation_failed",
    message: `Could not create backup directory: ${BACKUP_BASE_DIR}`,
    context: { directory: BACKUP_BASE_DIR, error: errorMsg },
  });
}
