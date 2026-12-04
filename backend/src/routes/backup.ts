import { Router, Response, NextFunction } from "express";
import { authenticate, requireAdmin, requireBrowserSession, AuthRequest } from "../middleware/auth";
import { asBackupJobError } from "../services/backup/backupFailure";
import { AppError } from "../middleware/errorHandler";
import logger from "../utils/logger";
import { prisma } from "../db";
import * as fs from "fs";
import * as path from "path";
import { z } from "zod";
import {
  createBackup,
  listBackups,
  getBackup,
  deleteBackup,
  restoreBackup,
  cleanupOldBackups,
} from "../services/backupService";
import {
  syncToCloud,
  listCloudBackups,
  assertWebdavReady,
  asCloudJobError,
  testConnection,
} from "../services/cloudSyncService";
import {
  assertCloudBackupNotPresent,
  importBackupFromCloud,
} from "../services/backup/cloudBackupImport";
import { serializeBigInt } from "../utils/serializeBigInt";
import { backupRestoreLimiter, recoveryKeyLimiter } from "../middleware/rateLimit";
import { requirePasswordReauth } from "../services/account/reauthPassword";
import { verifyReauthAssertion } from "../services/webauthn/reauth";
import { BACKUP_BASE_DIR } from "../services/backup/backupConfig";
import { normalizeRecoveryKey } from "../services/backup/recoveryKey";
import { invalidRecoveryKey } from "../services/backup/restoreRecoveryKey";
import {
  findRunningJob,
  startExclusiveJob,
  startJob,
  type JobKind,
} from "../services/jobs/jobRegistry";

/** A backup and a restore must never overlap, whichever of the two started first. */
const BACKUP_JOB_KINDS: readonly JobKind[] = ["backup.create", "backup.restore"];

/** One upload or download against the share per instance at a time. */
const CLOUD_JOB_KINDS: readonly JobKind[] = ["backup.cloudSync", "backup.cloudDownload"];

function assertNoCloudJobRunning(): void {
  if (findRunningJob(CLOUD_JOB_KINDS)) {
    throw new AppError(
      "A WebDAV backup upload or download is already running",
      409,
      "WEBDAV_BACKUP_BUSY"
    );
  }
}

const router = Router();

// All routes require authentication and admin privileges
router.use(authenticate);
router.use(requireAdmin);

// Validation schemas
const createBackupSchema = z.object({
  type: z.enum(["full", "partial"]).optional(),
  retentionDays: z.number().int().positive().optional(),
});

const restoreBackupSchema = z.object({
  scope: z.enum(["full", "database", "files"]),
  createBackupBefore: z.boolean().optional().default(true),
  /**
   * Set by the restore dialog on its SECOND attempt, after the first was
   * refused with `RESTORE_ENCRYPTION_KEY_MISMATCH` and the admin ticked the
   * acknowledgement. Never a default: the whole point is that somebody was
   * told the stored credentials will be unreadable and said yes anyway.
   */
  acceptEncryptionKeyChange: z.boolean().optional().default(false),
  /**
   * The recovery key of the instance that wrote the archive, pasted after a
   * `RESTORE_ENCRYPTION_KEY_MISMATCH`. Checked against the archive inside the
   * job and installed before the dump replays. A plain bounded string here so
   * a Zod issue can never carry the value; the format is checked below.
   */
  recoveryKey: z.string().max(256).optional(),
  /**
   * Set on a SECOND attempt, after `RESTORE_ARCHIVE_UNENCRYPTED`: the admin
   * confirmed this one unencrypted archive from the share as a legacy restore.
   * Never a default.
   */
  acceptUnencryptedArchive: z.boolean().optional().default(false),
  /**
   * A restore with `recoveryKey` REPLACES the instance's encryption key, so it
   * carries the same fresh re-authentication as reading the key does: the
   * password (+ `code` / `recoveryCode` with two-factor on) or a passkey
   * assertion. Ignored without `recoveryKey`.
   */
  password: z.string().max(1024).optional(),
  code: z.string().max(32).optional(),
  recoveryCode: z.string().max(64).optional(),
  passkeyResponse: z.record(z.string(), z.unknown()).optional(),
});

/** The recovery-key gate, only for a restore that carries a key: browser session + limiter. */
function recoveryKeyRestoreGate(req: AuthRequest, res: Response, next: NextFunction): void {
  const body = req.body as { recoveryKey?: unknown } | undefined;
  if (body?.recoveryKey === undefined) {
    next();
    return;
  }
  requireBrowserSession(req, res, (blocked?: unknown) => {
    if (blocked) {
      next(blocked);
      return;
    }
    recoveryKeyLimiter(req, res, next);
  });
}

// ─── Literal routes (must be defined before parametric /:id routes) ──────────

/**
 * GET /api/v1/backup
 * List all backups
 */
router.get("/", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const backups = await listBackups();
    res.json({ backups: serializeBigInt(backups) });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/v1/backup/status
 * Get current backup status
 */
router.get("/status", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const allBackups = await listBackups();
    const running = allBackups.find((b) => b.status === "running");

    res.json({
      running: !!running,
      currentBackup: running ? serializeBigInt(running) : null,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/backup
 * Create a new backup
 */
router.post("/", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const body = createBackupSchema.parse(req.body);
    // A restore is not a `backup` row, so the row check below cannot see one.
    if (findRunningJob(BACKUP_JOB_KINDS)) {
      throw new AppError("A backup operation is already running", 409);
    }

    // Pre-compute paths so we can store them in the DB record created inside
    // the transaction. BACKUP_BASE_DIR is the service's own constant, so the
    // two cannot disagree.
    const RETENTION_DAYS = parseInt(process.env.BACKUP_RETENTION_DAYS || "30", 10);
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const precomputedId = `backup-${timestamp}`;
    const backupDir = path.join(BACKUP_BASE_DIR, precomputedId);
    const tempDir = path.join(backupDir, "temp");
    const dbBackupPath = path.join(tempDir, "database.sql");
    const filesBackupPath = path.join(tempDir, "uploads.tar.gz");
    const finalArchivePath = path.join(backupDir, `${precomputedId}.tar.gz`);

    // Atomically check for a running backup AND insert the new 'running' record in one
    // Serializable transaction. This fully closes the TOCTOU window between concurrent
    // POST /backup requests: no second request can sneak past the findFirst check and
    // also insert its own record before ours is visible to the DB.
    await prisma.$transaction(
      async (tx) => {
        const running = await tx.backup.findFirst({ where: { status: "running" } });
        if (running) {
          throw new AppError("A backup is already running", 409);
        }

        await tx.backup.create({
          data: {
            id: precomputedId,
            type: body.type || "full",
            status: "running",
            backupPath: finalArchivePath,
            dbBackupPath,
            filesBackupPath,
            retentionDays: body.retentionDays || RETENTION_DAYS,
            startedAt: new Date(),
          },
        });
      },
      { isolationLevel: "Serializable" }
    );

    // The dump, the file archive and the off-site copy take minutes on a real
    // instance, and the browser gives up after ten seconds — it used to report
    // "failed" over a backup that went on to complete. The row is written, so
    // the work runs as a job and the answer is its handle (202).
    // Checked and registered in one step: a restore that started while the row was
    // being written (the awaits above) would otherwise run alongside this backup.
    const job = startExclusiveJob("backup.create", BACKUP_JOB_KINDS, req.userId!, () =>
      createBackup({
        type: body.type,
        retentionDays: body.retentionDays,
        existingRecord: {
          id: precomputedId,
          backupPath: finalArchivePath,
          dbBackupPath,
          filesBackupPath,
        },
      }).then(
        (backupId) => ({ backupId }),
        (err: unknown) => {
          throw asBackupJobError(err, "BACKUP_FAILED");
        }
      )
    );

    if (!job) {
      // The row this request wrote describes a backup that will never run.
      await prisma.backup.delete({ where: { id: precomputedId } });
      throw new AppError("A backup operation is already running", 409);
    }

    res.status(202).json({
      success: true,
      data: { jobId: job.id, backupId: precomputedId },
    });
  } catch (error) {
    logger.error({
      operation: "backup_create_error",
      message: "Failed to create backup",
      error: {
        message: error instanceof Error ? error.message : "Unknown error",
        stack: error instanceof Error ? error.stack : undefined,
        name: error instanceof Error ? error.name : undefined,
      },
    });
    next(error);
  }
});

/**
 * POST /api/v1/backup/cleanup
 * Cleanup old backups
 */
router.post("/cleanup", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const deletedCount = await cleanupOldBackups();
    res.json({
      success: true,
      deletedCount,
      message: `Cleaned up ${deletedCount} old backup(s)`,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/v1/backup/cloud/list
 * List backups from WebDAV
 */
router.get("/cloud/list", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const backups = await listCloudBackups();
    res.json({ backups: serializeBigInt(backups) });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/backup/cloud/test
 * Test WebDAV connection
 */
router.post("/cloud/test", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await testConnection();
    res.json(result);
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/backup/cloud/download
 * Download backup from WebDAV
 */
router.post("/cloud/download", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const cloudDownloadSchema = z.object({
      // Only allow simple filenames. This prevents directory traversal like ../../etc/passwd.
      // Backups created by TravStats are `backup-<timestamp>.tar.gz`.
      backupName: z
        .string()
        .min(1)
        .max(255)
        .regex(
          /^backup-[a-zA-Z0-9._-]+\.tar\.gz$/,
          "backupName must be a backup-*.tar.gz filename"
        ),
    });

    const { backupName } = cloudDownloadSchema.parse(req.body);
    const sanitized = path.basename(backupName);
    if (sanitized !== backupName) {
      throw new AppError("Invalid backupName", 400);
    }

    // Refused as the request they are; the transfer itself is a job (a
    // backup with photos takes longer than the browser waits).
    await assertWebdavReady();
    await assertCloudBackupNotPresent(sanitized);
    assertNoCloudJobRunning();
    const job = startJob("backup.cloudDownload", req.userId!, (reportProgress) =>
      importBackupFromCloud(sanitized, reportProgress).catch((err: unknown) => {
        throw asCloudJobError(err);
      })
    );
    res.status(202).json({ success: true, data: { jobId: job.id } });
  } catch (error) {
    next(error);
  }
});

// ─── Parametric routes (/:id must come after all literal routes) ──────────────

/**
 * GET /api/v1/backup/:id
 * Get backup details
 */
router.get("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const backup = await getBackup(id);
    res.json({ backup: serializeBigInt(backup) });
  } catch (error) {
    // The service throws with its status (forgejo#77); errorHandler reads it.
    next(error);
  }
});

/**
 * GET /api/v1/backup/:id/download
 * Download backup file
 */
router.get("/:id/download", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const backup = await getBackup(id);

    if (backup.status !== "completed") {
      throw new AppError("Backup is not completed", 400);
    }

    if (!backup.backupPath || !fs.existsSync(backup.backupPath)) {
      throw new AppError("Backup file not found", 404);
    }

    // Path containment check: ensure backupPath is within the expected base directory
    const resolvedPath = path.resolve(backup.backupPath);
    const resolvedBase = path.resolve(BACKUP_BASE_DIR);
    if (!resolvedPath.startsWith(resolvedBase + path.sep) && resolvedPath !== resolvedBase) {
      throw new AppError("Invalid backup path", 400);
    }

    const filename = path.basename(backup.backupPath);
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
    );
    res.setHeader("Content-Length", fs.statSync(backup.backupPath).size);

    const fileStream = fs.createReadStream(backup.backupPath);
    fileStream.pipe(res);
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/backup/:id/restore
 * Restore backup
 */
router.post(
  "/:id/restore",
  backupRestoreLimiter,
  recoveryKeyRestoreGate,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const body = restoreBackupSchema.parse(req.body);
      if (body.recoveryKey !== undefined) {
        if (normalizeRecoveryKey(body.recoveryKey) === null) throw invalidRecoveryKey();
        // Replacing the encryption key is as sensitive as reading it.
        if (body.passkeyResponse) {
          await verifyReauthAssertion(req.userId!, body.passkeyResponse);
        } else if (body.password) {
          await requirePasswordReauth(req.userId!, body);
        } else {
          throw new AppError(
            "Confirm with your password or a passkey",
            400,
            "RECOVERY_KEY_REAUTH_REQUIRED"
          );
        }
      }

      // Check if there's already a running backup or restore
      const allBackups = await listBackups();
      const running = allBackups.find((b) => b.status === "running");

      if (running || findRunningJob(BACKUP_JOB_KINDS)) {
        throw new AppError("A backup operation is already running", 409);
      }

      // The cheap preconditions answer synchronously, with their own status;
      // everything that reads the archive (extraction, the preflight in
      // `inspectRestoreArchive`) runs inside the job and reports its code there.
      const backup = await getBackup(id);
      if (backup.status !== "completed") {
        throw new AppError("Backup is not completed", 400);
      }
      if (!backup.fileExists) {
        throw new AppError("Backup file not found", 404);
      }

      logger.info({
        operation: "restore_start",
        message: "Starting backup restore",
        backupId: id,
        scope: body.scope,
        createBackupBefore: body.createBackupBefore,
      });

      // A restore reads the whole archive twice, may take a safety backup
      // first and then replays the dump — minutes, not seconds. Run
      // synchronously, the browser announced "failed" while it completed, and
      // the admin's second click met this route's own 409. The preflight
      // refusals (RESTORE_ARCHIVE_*, RESTORE_ENCRYPTION_KEY_MISMATCH) arrive
      // as the job's error code, before anything was written, exactly as they
      // did as a response.
      // The check above answers early; this is the one that holds — checked
      // and registered in one step, after the awaits a second request could
      // have slipped through.
      const job = startExclusiveJob("backup.restore", BACKUP_JOB_KINDS, req.userId!, async () => {
        try {
          await restoreBackup(id, {
            scope: body.scope,
            createBackupBefore: body.createBackupBefore,
            acceptEncryptionKeyChange: body.acceptEncryptionKeyChange,
            recoveryKey: body.recoveryKey,
            acceptUnencryptedArchive: body.acceptUnencryptedArchive,
            requestedBy: req.userId,
          });
        } catch (err) {
          throw asBackupJobError(err, "RESTORE_FAILED");
        }
        return { backupId: id, scope: body.scope };
      });
      if (!job) throw new AppError("A backup operation is already running", 409);

      res.status(202).json({ success: true, data: { jobId: job.id } });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * DELETE /api/v1/backup/:id
 * Delete backup
 */
router.delete("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const { remote } = z.object({ remote: z.enum(["true", "false"]).optional() }).parse(req.query);
    await deleteBackup(id, remote === "true");
    res.json({
      success: true,
      message: "Backup deleted successfully",
    });
  } catch (error) {
    // The service throws with its status (forgejo#77); errorHandler reads it.
    next(error);
  }
});

/**
 * POST /api/v1/backup/:id/sync
 * Sync backup to WebDAV
 */
router.post("/:id/sync", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    // The cheap facts first, as the request: an unknown id is a 404 and an
    // unfinished backup a 400 whether or not WebDAV is switched on.
    const backup = await prisma.backup.findUnique({ where: { id } });
    if (!backup) throw new AppError("Backup not found", 404);
    if (backup.status !== "completed") throw new AppError("Backup is not completed", 400);
    await assertWebdavReady();
    // Directly before startJob, with no await between: two requests cannot
    // both pass this check.
    assertNoCloudJobRunning();
    const job = startJob("backup.cloudSync", req.userId!, () =>
      syncToCloud(id).catch((err: unknown) => {
        throw asCloudJobError(err);
      })
    );
    res.status(202).json({ success: true, data: { jobId: job.id } });
  } catch (error) {
    next(error);
  }
});

export default router;
