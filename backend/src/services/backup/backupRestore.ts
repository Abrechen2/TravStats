import { spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { prisma } from "../../db";
import logger from "../../utils/logger";
import { DATABASE_URL } from "../../utils/database";
import {
  BACKUP_BASE_DIR,
  DOCKER_DB_CONTAINER,
  ENCRYPTION_FINGERPRINT_KEY,
  RestoreOptions,
} from "./backupConfig";
import { parseDatabaseUrl } from "./backupDatabase";
import { AppError } from "../../middleware/errorHandler";
import { encryptionKeyFingerprint } from "../../utils/encryption";
import { runSyncSchemaCheck } from "../sync/schemaCheck";
import {
  CLEAN_SCHEMA_PREAMBLE,
  PsqlRestoreError,
  SOFT_CLEAN_SCHEMA_PREAMBLE,
  createNonSuperuserDumpFilter,
  feedPsql,
} from "./restorePsql";
import { isNonSuperuserRole } from "./dbRole";
import { sweepAfterFilesRestore } from "../files/restoreSweep";
import {
  listLocalMigrations,
  migrationEpilogue,
  missingMigrations,
  planArchiveMigrations,
  readArchiveSchema,
} from "./restoreMigrations";
import { restoreDatabaseThenSettle } from "./restoreAftermath";
import {
  installArchiveKey,
  prepareKeySwap,
  finishKeySwap,
  resolveArchiveRecoveryKey,
  revertKeySwap,
} from "./restoreRecoveryKey";
import { archiveDecryption, extractBackupArchive, plainArchivePolicy } from "./archiveExtract";

// Their home is restoreAftermath.ts; the tests and the share-link suite still
// reach them through this module.
export {
  afterDatabaseRestore,
  keepRestoredBackupUsable,
  readInstanceIdentity,
  restoreInstanceIdentity,
} from "./restoreAftermath";

/**
 * Unpack an uploads archive so the files land where their database rows expect.
 *
 * The archive stores its entries as `uploads/<dir>/...` (see backupFiles.ts), so
 * the extraction target is the PARENT of the uploads directory, not the uploads
 * directory itself. Extracting into `uploads` produced `uploads/uploads/<dir>/…`:
 * every image and receipt restored, reported as restored, and unreachable under
 * the filename stored in the database (audit finding AUD-006).
 *
 * Fixing the target rather than the archive layout keeps every backup already
 * written restorable — the old archives are not wrong, the unpacking was.
 *
 * Exported for the round-trip test: the pairing of layout and target is the
 * thing that broke, and a test that only reads the tarball cannot see it.
 */
export async function extractUploadsArchive(
  archivePath: string,
  uploadsDir: string
): Promise<void> {
  fs.mkdirSync(uploadsDir, { recursive: true });
  const uploadsParent = path.dirname(uploadsDir);

  await new Promise<void>((resolve, reject) => {
    const tar = spawn("tar", ["-xzf", archivePath, "-C", uploadsParent], {
      stdio: ["ignore", "ignore", "pipe"],
    });

    // Carry tar's own complaint into the error. A restore that fails is the
    // moment somebody most needs to know WHY, and an exit code alone sends them
    // looking in the wrong place.
    let stderr = "";
    tar.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    tar.on("close", (code: number) => {
      if (code !== 0) {
        const detail = stderr.trim().split("\n").slice(0, 3).join("; ");
        reject(new Error(`tar extraction failed with code ${code}${detail ? `: ${detail}` : ""}`));
      } else {
        resolve();
      }
    });

    tar.on("error", reject);
  });
}

/** Everything a restore can find wrong with an archive before it writes. */
export type RestoreArchiveProblem =
  | { kind: "missingDatabasePart" }
  | { kind: "missingFilesPart" }
  | { kind: "unreadableFilesPart"; detail: string }
  | { kind: "encryptionKeyMismatch"; archiveFingerprint: string; ownFingerprint: string };

/** Can `tar` read this archive end to end? The answer, not an exception. */
async function listArchive(
  archivePath: string
): Promise<{ ok: true } | { ok: false; detail: string }> {
  return new Promise((resolve) => {
    // `-t` lists without extracting, so this reads the whole archive and
    // writes nothing. It costs one full read of the uploads tarball before the
    // restore reads it again — accepted, because the alternative is finding
    // out it is corrupt with the database already replaced.
    const tar = spawn("tar", ["-tzf", archivePath], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    tar.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    tar.on("close", (code: number) => {
      if (code === 0) resolve({ ok: true });
      else
        resolve({
          ok: false,
          detail: stderr.trim().split("\n").slice(0, 3).join("; ") || `tar exited with ${code}`,
        });
    });
    tar.on("error", (error) => resolve({ ok: false, detail: error.message }));
  });
}

/**
 * Everything wrong with an extracted archive, asked BEFORE the restore writes.
 *
 * Two audit findings of 2026-09-20 live here, and they are the same defect
 * seen from two sides.
 *
 * SRV-RESTORE-002: a full restore whose `uploads.tar.gz` was corrupt replaced
 * the database first and then died unpacking the files. The database had
 * already moved — psql's `--single-transaction` rolls back a failing SQL run,
 * but it cannot roll back a run that SUCCEEDED before a later step failed. The
 * restore answered with an error over a database that was neither the archive
 * nor what had been there, and only the optional safety backup could undo it.
 *
 * SRV-RESTORE-003: a FILES restore from an archive with no `uploads.tar.gz`
 * logged a warning, skipped the only thing it had been asked to do, and
 * answered 200. Success is a claim about what happened; nothing had.
 *
 * SRV-RESTORE-001 is the third: the archive carries encrypted API keys, SMTP
 * passwords and Immich/Dawarich tokens, and the key that wrote them lives in
 * `/app/data/secrets`, which is NOT in the archive. Restoring onto an instance
 * with different secrets therefore completes and reports success while every
 * one of those values becomes unreadable — measured as `hasKey=true`,
 * `hasAccess=false`, connection test 400. The fingerprint in `metadata.json`
 * makes that decidable; the caller decides what to do about it.
 *
 * Returns the problems rather than throwing, so the caller can rank them: an
 * encryption-key mismatch is acknowledgeable, a corrupt archive is not.
 * Archives written before the fingerprint existed carry none, and a missing
 * one is NOT reported — an absent answer is not a wrong one, and refusing
 * every older archive would be a worse bug than the one this prevents.
 */
export async function inspectRestoreArchive(
  tempDir: string,
  scope: RestoreOptions["scope"]
): Promise<RestoreArchiveProblem[]> {
  const problems: RestoreArchiveProblem[] = [];
  const dbBackupPath = path.join(tempDir, "database.sql");
  const filesBackupPath = path.join(tempDir, "uploads.tar.gz");
  const wantsDatabase = scope === "full" || scope === "database";
  const wantsFiles = scope === "full" || scope === "files";

  if (wantsDatabase && !fs.existsSync(dbBackupPath)) {
    problems.push({ kind: "missingDatabasePart" });
  }

  if (wantsFiles) {
    if (!fs.existsSync(filesBackupPath)) {
      problems.push({ kind: "missingFilesPart" });
    } else {
      const listed = await listArchive(filesBackupPath);
      if (!listed.ok) problems.push({ kind: "unreadableFilesPart", detail: listed.detail });
    }
  }

  if (wantsDatabase) {
    const archiveFingerprint = readArchiveEncryptionFingerprint(tempDir);
    const ownFingerprint = encryptionKeyFingerprint();
    if (archiveFingerprint && archiveFingerprint !== ownFingerprint) {
      problems.push({ kind: "encryptionKeyMismatch", archiveFingerprint, ownFingerprint });
    }
  }

  return problems;
}

/** The fingerprint `metadata.json` names, or null when it names none. A
 *  metadata file that will not parse is treated as naming none — it is a
 *  descriptive sidecar, and refusing a restore over it would be a new way to
 *  lose data. */
function readArchiveEncryptionFingerprint(tempDir: string): string | null {
  const metadataPath = path.join(tempDir, "metadata.json");
  if (!fs.existsSync(metadataPath)) return null;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(metadataPath, "utf-8"));
    if (!parsed || typeof parsed !== "object") return null;
    const value = (parsed as Record<string, unknown>)[ENCRYPTION_FINGERPRINT_KEY];
    return typeof value === "string" && value ? value : null;
  } catch (error) {
    logger.warn({
      operation: "restore_metadata_unreadable",
      message: "Could not read metadata.json from the archive; continuing without it",
      error: error instanceof Error ? error.message : "Unknown error",
    });
    return null;
  }
}

/** The refusal an unacceptable problem becomes. Each names what to do about
 *  it, because the admin reading it is mid-recovery. */
function toRestoreError(problem: RestoreArchiveProblem): AppError {
  switch (problem.kind) {
    case "missingDatabasePart":
      return new AppError(
        "This archive carries no database.sql, so the requested database restore cannot be performed.",
        400,
        "RESTORE_ARCHIVE_INCOMPLETE"
      );
    case "missingFilesPart":
      return new AppError(
        "This archive carries no uploads.tar.gz, so the requested file restore cannot be performed.",
        400,
        "RESTORE_ARCHIVE_INCOMPLETE"
      );
    case "unreadableFilesPart":
      return new AppError(
        `This archive's uploads.tar.gz cannot be read (${problem.detail}). Nothing was restored.`,
        400,
        "RESTORE_ARCHIVE_UNREADABLE"
      );
    case "encryptionKeyMismatch":
      return new AppError(
        "This archive was written by an instance with a different encryption key, so its stored API keys, " +
          "SMTP password and Immich/Dawarich tokens cannot be decrypted here. Put the original key back " +
          "(ENCRYPTION_KEY, or encryption.key in the secrets directory) and retry, or confirm the restore " +
          "to continue and enter those credentials again afterwards.",
        409,
        "RESTORE_ENCRYPTION_KEY_MISMATCH"
      );
  }
}

/**
 * psql's own exit code is not an opinion about the SQL it just ran.
 *
 * Without ON_ERROR_STOP it reports every statement's failure on stderr, carries
 * on with the next one and exits 0. Measured on 2026-09-09: restoring a backup
 * over a database that had moved on produced "relation already exists" and
 * duplicate-key errors for the whole file, exit code 0, a success message in the
 * UI — and the old data untouched (audit finding AUD-007). A restore that
 * silently does nothing is worse than one that fails, because it is believed.
 *
 * --single-transaction makes it all-or-nothing as well: a restore that stops
 * halfway — in the dump or in one of the appended migrations (forgejo#157) —
 * leaves the database exactly as it was.
 */
const PSQL_STRICT = ["-v", "ON_ERROR_STOP=1", "--single-transaction"] as const;

/**
 * Replay the dump, framed by the clean-schema preamble and the migration
 * epilogue, through `docker exec … psql` where configured, else psql.
 *
 * Falls back to direct psql only when the container cannot be FOUND. It used
 * to fall back whenever the docker run failed at all, so a restore refused by
 * psql inside the container ran a second time and reported the second run's
 * error — "spawn psql ENOENT" where the real answer was the database's.
 */
async function runRestorePsql(
  dbInfo: ReturnType<typeof parseDatabaseUrl>,
  dumpPath: string,
  epilogue: string
): Promise<void> {
  const env = { ...process.env, PGPASSWORD: dbInfo.password };
  // Spawn with array args, never a shell string (no interpolation).
  // An ordinary role cannot recreate postgis, so it keeps the extensions and
  // drops only its own objects; a superuser keeps the original clean-slate path
  // (forgejo#415 N5).
  const nonSuperuser = await isNonSuperuserRole(dbInfo);
  const run = (cmd: string, args: string[]): Promise<void> =>
    nonSuperuser
      ? feedPsql(
          cmd,
          args,
          env,
          dumpPath,
          SOFT_CLEAN_SCHEMA_PREAMBLE,
          epilogue,
          createNonSuperuserDumpFilter()
        )
      : feedPsql(cmd, args, env, dumpPath, CLEAN_SCHEMA_PREAMBLE, epilogue);
  const direct = (): Promise<void> =>
    run("psql", [
      ...PSQL_STRICT,
      "-h",
      dbInfo.host,
      "-p",
      dbInfo.port.toString(),
      "-U",
      dbInfo.user,
      dbInfo.database,
    ]);

  if (process.env.DOCKER !== "true") return direct();

  const dbContainer = process.env.DOCKER_DB_CONTAINER || DOCKER_DB_CONTAINER;
  const containerFound = await new Promise<boolean>((resolve) => {
    const proc = spawn(
      "docker",
      ["ps", "--filter", `name=${dbContainer}`, "--format", "{{.Names}}"],
      {
        stdio: ["ignore", "pipe", "ignore"],
      }
    );
    let names = "";
    proc.stdout.on("data", (data: Buffer) => (names += data.toString()));
    proc.on("close", (code) => resolve(code === 0 && names.trim().length > 0));
    proc.on("error", () => resolve(false));
  });
  if (!containerFound) return direct();
  return run("docker", [
    "exec",
    "-i",
    dbContainer,
    "psql",
    ...PSQL_STRICT,
    "-U",
    dbInfo.user,
    dbInfo.database,
  ]);
}

/**
 * A psql run that stopped inside one of the appended migrations becomes
 * RESTORE_MIGRATION_FAILED, naming it. psql had not committed, so the
 * database is exactly as it was — the old two-step restore could not say
 * that, because it ran `migrate deploy` after the dump had already committed.
 * Anything else passes through for `asBackupJobError` to classify.
 */
function asMigrationFailure(error: unknown): unknown {
  if (!(error instanceof PsqlRestoreError) || !error.failedMigration) return error;
  return new AppError(
    `This archive could not be brought up to this version's schema: migration ` +
      `${error.failedMigration} failed on its data (${error.message}). The restore ran as one ` +
      "transaction and was rolled back; nothing was changed.",
    422,
    "RESTORE_MIGRATION_FAILED"
  );
}

/**
 * Ask the committed database whether it is what this version expects: every
 * migration recorded (forgejo#157 — a restore once left `_prisma_migrations`
 * rolled back and every later migration blocked) and every sync trigger in
 * place. Both should hold by construction; this is the check that would have
 * caught the original bug, and it says so loudly if they ever do not.
 */
async function assertRestoredSchema(localMigrations: string[]): Promise<void> {
  const missing = await missingMigrations(localMigrations);
  const schema = await runSyncSchemaCheck();
  const triggers = schema.ok ? [] : schema.missing;
  if (missing.length === 0 && triggers.length === 0) return;
  throw new AppError(
    "The database was restored, but it does not match this version's schema" +
      (missing.length > 0 ? `; migrations not recorded: ${missing.join(", ")}` : "") +
      (triggers.length > 0 ? `; sync triggers missing: ${triggers.join(", ")}` : "") +
      ". Check the server log for the restore output.",
    500,
    "RESTORE_SCHEMA_INCOMPLETE"
  );
}

export async function restoreBackup(
  id: string,
  options: RestoreOptions,
  createBackupFn: (opts: { type: "full" }) => Promise<string>
): Promise<void> {
  const backup = await prisma.backup.findUnique({
    where: { id },
  });

  // Each precondition carries its status (forgejo#77): the route passes the
  // error straight to errorHandler, and a bare Error would reach the admin as
  // a 500 — a server fault — for an id that simply does not exist.
  if (!backup) {
    throw new AppError("Backup not found", 404);
  }

  if (backup.status !== "completed") {
    throw new AppError("Backup is not completed", 400);
  }

  if (!backup.backupPath || !fs.existsSync(backup.backupPath)) {
    throw new AppError("Backup file not found", 404);
  }

  const tempDir = path.join(BACKUP_BASE_DIR, "restore-temp");
  fs.mkdirSync(tempDir, { recursive: true });

  try {
    // Which key opens the archive is decided from its header before a byte is
    // decrypted: a missing or wrong recovery key is refused here, and a failed
    // verification while unpacking stops the restore before the preflight, the
    // safety backup and any write (archiveCrypto.ts). An old plain archive has
    // no header and unpacks as before.
    const decryption = await archiveDecryption(
      backup.backupPath,
      options.recoveryKey,
      plainArchivePolicy(backup.metadata, options.acceptUnencryptedArchive)
    );
    logger.info({
      operation: "restore_extract",
      message: "Extracting backup archive",
      encrypted: decryption.decryptKeyHex !== null,
    });
    await extractBackupArchive(backup.backupPath, tempDir, decryption.decryptKeyHex);

    // Every objection to this archive, BEFORE a byte is written and before the
    // safety backup is taken — a refused restore should cost neither a changed
    // database nor a pointless archive. See `inspectRestoreArchive` for the
    // three audit findings this ordering answers.
    const problems = await inspectRestoreArchive(tempDir, options.scope);
    // A pasted recovery key is checked against the archive's fingerprint
    // here, before the safety backup and before a byte is written; it is
    // installed only right before the dump replays (restoreRecoveryKey.ts).
    const mismatch = problems.find((problem) => problem.kind === "encryptionKeyMismatch");
    const archiveKeyHex =
      mismatch && options.recoveryKey !== undefined
        ? resolveArchiveRecoveryKey(options.recoveryKey, mismatch.archiveFingerprint)
        : null;
    const refusals = problems.filter(
      (problem) =>
        !(
          problem.kind === "encryptionKeyMismatch" &&
          (options.acceptEncryptionKeyChange || archiveKeyHex !== null)
        )
    );
    if (refusals.length > 0) {
      logger.warn({
        operation: "restore_refused",
        message: "Restore refused before writing anything",
        backupId: id,
        scope: options.scope,
        problems: refusals.map((problem) => problem.kind),
      });
      throw toRestoreError(refusals[0]);
    }
    if (mismatch && archiveKeyHex === null) {
      logger.warn({
        operation: "restore_encryption_key_mismatch_accepted",
        message:
          "The archive's encrypted values were written with a different key and will not decrypt here; the caller accepted this. Every stored API key, SMTP password and Immich/Dawarich token has to be entered again.",
        backupId: id,
      });
    }

    const dbBackupPath = path.join(tempDir, "database.sql");
    const filesBackupPath = path.join(tempDir, "uploads.tar.gz");
    const wantsDatabase = options.scope === "full" || options.scope === "database";

    // Which version wrote the archive, asked of its own `_prisma_migrations`
    // (forgejo#157): a newer one is refused here, an older one gets its
    // missing migrations appended to the same psql transaction.
    const localMigrations = wantsDatabase ? listLocalMigrations() : [];
    const pendingMigrations = wantsDatabase
      ? planArchiveMigrations(await readArchiveSchema(dbBackupPath), localMigrations)
      : [];
    if (pendingMigrations.length > 0) {
      logger.info({
        operation: "restore_archive_older",
        message: "The archive predates this version; its missing migrations run inside the restore",
        backupId: id,
        pending: pendingMigrations,
      });
    }

    // Create backup before restore if requested. After the preflight, so a
    // broken archive does not leave a spurious archive behind.
    if (options.createBackupBefore) {
      logger.info({
        operation: "restore_backup_before",
        message: "Creating backup before restore",
      });
      await createBackupFn({ type: "full" });
    }

    // Restore database if requested
    if (wantsDatabase) {
      logger.info({ operation: "restore_db", message: "Restoring database" });
      // NOTE: no HTTP surface sets `targetDatabaseUrl`. The admin UI used to
      // offer a field for it and the route's Zod schema silently dropped it, so
      // an administrator who typed another database watched this instance be
      // overwritten instead (audit finding AUD-008). The field is gone; the
      // option stays for callers inside the process, and any future UI for it
      // has to add the schema entry AND show the resolved target before writing.
      const dbUrl = options.targetDatabaseUrl || DATABASE_URL;
      const dbInfo = parseDatabaseUrl(dbUrl);
      const swap = archiveKeyHex
        ? await prepareKeySwap(archiveKeyHex, options.requestedBy ?? null)
        : null;
      let replaced = false;

      try {
        await restoreDatabaseThenSettle(
          backup,
          async () => {
            if (swap) installArchiveKey(swap);
            try {
              await runRestorePsql(dbInfo, dbBackupPath, migrationEpilogue(pendingMigrations));
            } catch (error) {
              // psql rolled back: the rows are still under the previous key.
              if (swap) revertKeySwap(swap);
              throw asMigrationFailure(error);
            }
            replaced = true;
            logger.info({
              operation: "restore_db_complete",
              message: "Database restored",
              migrationsApplied: pendingMigrations.length,
            });
          },
          () => assertRestoredSchema(localMigrations)
        );
      } finally {
        // The identity kept from before the dump was encrypted under the old
        // key; once the dump is in, it belongs under the new one — also when a
        // later verification step failed, because the key has changed either way.
        if (swap && replaced) await finishKeySwap(swap);
      }
    }

    // Restore files if requested. The part is known to be present and
    // readable by now — the preflight above refused the restore otherwise,
    // where it used to warn, skip, and report success (SRV-RESTORE-003).
    if (options.scope === "full" || options.scope === "files") {
      logger.info({ operation: "restore_files", message: "Restoring files" });
      const uploadsDir = path.join(__dirname, "../../../uploads");
      await extractUploadsArchive(filesBackupPath, uploadsDir);
      // tar merges: nothing it unpacked was judged against the rows now in
      // the database. The files of accounts that no longer exist go here,
      // not an hour from now (forgejo#287).
      await sweepAfterFilesRestore(filesBackupPath);
      logger.info({ operation: "restore_files_complete", message: "Files restored" });
    }

    // Cleanup
    fs.rmSync(tempDir, { recursive: true, force: true });

    logger.info({
      operation: "restore_complete",
      message: "Backup restored successfully",
      backupId: id,
      scope: options.scope,
    });
  } catch (error) {
    // Cleanup on error
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }

    logger.error({
      operation: "restore_failed",
      message: "Restore failed",
      backupId: id,
      error: error instanceof Error ? error.message : "Unknown error",
    });

    throw error;
  }
}
