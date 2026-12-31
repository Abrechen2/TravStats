/**
 * The account archive (forgejo#433): one account as a ZIP with every record and
 * every file, to move it to another TravStats server, and the import that reads
 * such a ZIP into an EMPTY account. Both run as jobs (`GET /jobs/:id`).
 * Enveloped response family.
 *
 *   GET  /me/account-archive                     can this account take an import?
 *   POST /me/account-archive/export              start an export -> { jobId }
 *   GET  /me/account-archive/export/:exportId    download the finished ZIP
 *   POST /me/account-archive/import              upload a ZIP (field `archive`) -> { jobId }
 */
import { Router, Response, NextFunction } from "express";
import multer from "multer";
import { createMulter } from "../utils/createMulter";
import { randomUUID } from "crypto";
import { z } from "zod";

import {
  authenticate,
  AuthRequest,
  requireBrowserSession,
  requireWriteScope,
} from "../middleware/auth";
import { rejectDemo } from "../middleware/demoGuard";
import { AppError } from "../middleware/errorHandler";
import { accountArchiveLimiter, accountExportReauthLimiter } from "../middleware/meExportLimiter";
import { prisma } from "../db";
import { requirePasswordReauth } from "../services/account/reauthPassword";
import { verifyReauthAssertion } from "../services/webauthn/reauth";
import {
  findExport,
  importReadiness,
  startAccountExport,
  ensureWorkDir,
  startAccountImport,
} from "../services/accountArchive/archiveJobs";
import { archiveMaxBytes } from "../services/accountArchive/format";

const router = Router();

const upload = createMulter({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      ensureWorkDir().then(
        (dir) => cb(null, dir),
        (err: Error) => cb(err, "")
      );
    },
    filename: (_req, _file, cb) => cb(null, `${randomUUID()}.upload`),
  }),
  limits: { fileSize: archiveMaxBytes(), files: 1, fields: 2, parts: 3 },
});

function receiveArchive(req: AuthRequest, res: Response, next: NextFunction): void {
  upload.single("archive")(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      next(new AppError("The account archive is too large", 413, "ACCOUNT_ARCHIVE_TOO_LARGE"));
      return;
    }
    next(err);
  });
}

router.get("/", authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const readiness = await importReadiness(req.userId!);
    res.json({ success: true, data: { ...readiness, maxBytes: archiveMaxBytes() } });
  } catch (error) {
    next(error);
  }
});

const exportReauthSchema = z
  .object({
    password: z.string().max(1024).optional(),
    code: z.string().max(32).optional(),
    recoveryCode: z.string().max(64).optional(),
    passkeyResponse: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

router.post(
  "/export",
  authenticate,
  // The shared demo account is sample data on a public instance; nothing to move.
  rejectDemo,
  requireWriteScope,
  // The whole account in one file (location history, kept mails): a signed-in browser only,
  // the same gate as the import — a leaked API token cannot carry it off.
  requireBrowserSession,
  accountExportReauthLimiter,
  accountArchiveLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      // A fresh re-authentication, as for the recovery key (sources review L3): a
      // session cookie alone cannot carry the whole account off. 403, not 401 — the
      // client signs out on every 401.
      const body = exportReauthSchema.parse(req.body ?? {});
      if (body.passkeyResponse) {
        await verifyReauthAssertion(req.userId!, body.passkeyResponse);
      } else if (body.password) {
        await requirePasswordReauth(req.userId!, body);
      } else {
        throw new AppError("Confirm with your password or a passkey", 403, "REAUTH_REQUIRED");
      }
      const user = await prisma.user.findUnique({
        where: { id: req.userId! },
        select: { username: true },
      });
      if (!user) throw new AppError("Account not found", 404, "ACCOUNT_ARCHIVE_NOT_FOUND");
      const job = startAccountExport(req.userId!, user.username);
      res.status(202).json({ success: true, data: { jobId: job.id } });
    } catch (error) {
      next(error);
    }
  }
);

const exportParams = z.object({ exportId: z.string().uuid() });

router.get(
  "/export/:exportId",
  authenticate,
  (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = exportParams.safeParse(req.params);
      const stored = parsed.success ? findExport(parsed.data.exportId, req.userId!) : null;
      if (!stored) throw new AppError("Export not found", 404, "ACCOUNT_ARCHIVE_NOT_FOUND");
      res.setHeader("Content-Type", "application/zip");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(stored.filename)}`
      );
      res.sendFile(stored.path, (err) => {
        if (err && !res.headersSent) next(err);
      });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  "/import",
  authenticate,
  rejectDemo,
  requireWriteScope,
  requireBrowserSession,
  accountArchiveLimiter,
  receiveArchive,
  (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.file) throw new AppError("No archive uploaded", 400, "ACCOUNT_ARCHIVE_INVALID");
      const job = startAccountImport(req.userId!, req.file.path);
      res.status(202).json({ success: true, data: { jobId: job.id } });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
