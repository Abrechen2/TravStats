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
  // archive.file() opens files lazily and treats an absent input as a warning.
  // Both parts are mandatory. Supplying stats also keeps the tar plugin from
  // buffering an entire stream to determine the entry size.
  const parts = [
    { path: dbBackupPath, name: "database.sql" },
    { path: filesBackupPath, name: "uploads.tar.gz" },
  ];
  const stats = await Promise.all(parts.map((part) => fs.promises.lstat(part.path)));
  if (stats.some((stat) => !stat.isFile())) {
    throw new Error("Backup inputs must be regular files");
  }
  const metadataJson = JSON.stringify(metadata, null, 2);
  const encryptor = createArchiveEncryptor({ keyHex });
  const archive = archiver("tar", { gzip: true });
  const output = fs.createWriteStream(finalArchivePath);
  const sources: fs.ReadStream[] = [];
  const closed: Promise<void>[] = [];
  const done = pipeline(archive, encryptor, output);
  // An error from a queued entry can arrive after the pipeline has settled.
  // Preserve the first failure without exposing paths in the diagnostic.
  archive.on("error", () => {
    logger.warn({ operation: "backup_archive_error", message: "Backup archive stream failed" });
  });
  try {
    for (const [index, part] of parts.entries()) {
      const source = fs.createReadStream(part.path);
      sources.push(source);
      closed.push(new Promise<void>((resolve) => source.once("close", resolve)));
      // archiver pipes input through a PassThrough, which does not forward
      // source errors. Fail the pipeline even if the file vanished after stat.
      source.on("error", (err) => archive.destroy(err));
      archive.append(source, { name: part.name, stats: stats[index] });
    }
    archive.append(metadataJson, { name: "metadata.json" });
    void archive.finalize().catch((err: Error) => archive.destroy(err));
    await done;
  } catch (err) {
    archive.abort();
    archive.destroy();
    await done.catch(() => undefined);
    throw err;
  } finally {
    // abort() only stops queued jobs. The caller removes the temp directory as
    // soon as we return, so active readers must have released their handles.
    for (const source of sources) source.destroy();
    await Promise.all(closed);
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
