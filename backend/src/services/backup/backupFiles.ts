import * as fs from "fs";
import * as path from "path";
import archiver from "archiver";
import { pipeline } from "stream/promises";
import { prisma } from "../../db";
import { getInstanceSettings } from "../instanceSettingsService";
import { BACKED_UP_UPLOAD_DIRS } from "../../config/uploadDirs";
import { encryptionKeyFingerprint } from "../../utils/encryption";
import logger from "../../utils/logger";
import { ENCRYPTION_FINGERPRINT_KEY } from "./backupConfig";
import { createArchiveEncryptor } from "./archiveCrypto";

/**
 * Archive upload directories
 */
export async function archiveUploads(outputPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const uploadsDir = path.join(__dirname, "../../../uploads");

    if (!fs.existsSync(uploadsDir)) {
      logger.warn({ operation: "backup_files_missing", message: "Uploads directory not found" });
      // Create empty archive
      const archive = archiver("tar", { gzip: true });
      const output = fs.createWriteStream(outputPath);

      archive.pipe(output);
      archive.finalize();

      output.on("close", () => resolve(0));
      output.on("error", reject);
      return;
    }

    const archive = archiver("tar", { gzip: true });
    const output = fs.createWriteStream(outputPath);

    archive.pipe(output);

    // Every upload directory, from the single registry in
    // `config/uploadDirs.ts`. This list used to be hardcoded to three of the
    // six that exist, so `trip-photos`, `place-photos` and `profile-pictures`
    // were never archived — and since photo rows store only a `filename`, a
    // restore brought back every row with none of the images. A test in
    // `config/__tests__/uploadDirs.test.ts` fails when a new directory is
    // added to the source without being added to the registry.
    BACKED_UP_UPLOAD_DIRS.forEach((dir) => {
      const dirPath = path.join(uploadsDir, dir);
      if (fs.existsSync(dirPath)) {
        archive.directory(dirPath, `uploads/${dir}`);
      }
    });

    // A write failure (ENOSPC, EIO) is an 'error' on the file stream, not on
    // the archive; unhandled it is an uncaught exception that exits the server.
    output.on("error", (err: Error) => {
      archive.abort();
      logger.error({
        operation: "backup_files_error",
        message: "File archive could not be written",
        error: err.message,
      });
      reject(err);
    });

    archive.on("error", (err: Error) => {
      logger.error({
        operation: "backup_files_error",
        message: "File archive creation failed",
        error: err.message,
      });
      reject(err);
    });

    output.on("close", () => {
      resolve(archive.pointer());
    });

    archive.finalize();
  });
}

/**
 * Bundles the dump, the uploads archive and the metadata into the final backup
 * archive, encrypted under `keyHex` (the instance key) as it streams to disk
 * (`archiveCrypto.ts`): the tar.gz never exists in clear outside the temp
 * parts it is built from, and only one chunk is held in memory.
 */
export async function writeFinalArchive(
  finalArchivePath: string,
  dbBackupPath: string,
  filesBackupPath: string,
  metadata: Record<string, string | number>,
  keyHex: string
): Promise<void> {
  const archive = archiver("tar", { gzip: true });
  archive.file(dbBackupPath, { name: "database.sql" });
  archive.file(filesBackupPath, { name: "uploads.tar.gz" });
  archive.append(JSON.stringify(metadata, null, 2), { name: "metadata.json" });
  const output = fs.createWriteStream(finalArchivePath);
  // pipeline carries an ENOSPC on the file, an archiver error and an encryption
  // error alike into the rejection and tears the other streams down; an
  // unhandled stream error would exit the server instead of failing the backup.
  const done = pipeline(archive, createArchiveEncryptor({ keyHex }), output);
  // pipeline detaches its listeners once it settles, but archiver keeps working
  // through its queue and reports a vanished source file (the failed backup's
  // directory is already being removed) as a late 'error'. With no listener left
  // that exits the process; the first failure is the one that rejects, so later
  // ones are only logged. Measured on the CI runner as "Jest worker encountered
  // 4 child process exceptions".
  archive.on("error", (err: Error) => {
    logger.warn({
      operation: "backup_archive_late_error",
      message: "Archive error after the backup already failed",
      error: err.message,
    });
  });
  void archive.finalize().catch(() => undefined); // its failure surfaces through pipeline
  // A partial file is removed with the backup directory by createBackup's cleanup.
  try {
    await done;
  } catch (err) {
    // Stop archiver's queue: its pending source reads would otherwise fail once
    // that cleanup removes the directory.
    archive.abort();
    throw err;
  }
}

/**
 * Get metadata about current database state
 */
export async function getMetadata(): Promise<Record<string, string | number>> {
  const [userCount, flightCount, airportCount, achievementCount] = await Promise.all([
    prisma.user.count(),
    prisma.flight.count(),
    prisma.airport.count(),
    prisma.achievement.count(),
  ]);

  const { instanceName } = await getInstanceSettings();

  return {
    userCount,
    flightCount,
    airportCount,
    achievementCount,
    timestamp: new Date().toISOString(),
    instanceName,
    // Which key the encrypted columns in this dump were written with. A
    // restore compares it with its own and refuses to finish silently when
    // they differ — see `inspectRestoreArchive` in backupRestore.ts. Not the
    // key: a truncated, domain-separated hash of it.
    [ENCRYPTION_FINGERPRINT_KEY]: encryptionKeyFingerprint(),
  };
}
