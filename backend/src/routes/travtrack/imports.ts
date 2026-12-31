import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { createMulter } from "../../utils/createMulter";

import { prisma } from "../../db";
import { authenticate, requireWriteScope, type AuthRequest } from "../../middleware/auth";
import { rejectDemo } from "../../middleware/demoGuard";
import { AppError } from "../../middleware/errorHandler";
import { travTrackImportLimiter } from "../../middleware/travTrackImportLimiter";
import {
  deleteTravTrackImport,
  fileImportsFull,
  hasLiveImport,
  importOrigin,
  listTravTrackImports,
  startGpxImport,
} from "../../services/travtrack/imports/fileImport";
import { spoolStorage } from "../../services/travtrack/imports/spool";
import { TRACK_IMPORT_MAX_BYTES } from "../../services/travtrack/imports/trackFormat";
import { busy, readerQueueFull } from "../../services/travtrack/imports/trackFileChild";
import {
  getDawarichCopy,
  resumeDawarichCopy,
  startDawarichCopy,
  stopDawarichCopy,
} from "../../services/travtrack/imports/dawarichImport";
import { travTrackDawarichCopySchema } from "../../schemas/travtrack";
import logger from "../../utils/logger";
import { travTrackTier } from "./gate";

/**
 * File imports into TravTrack (TravTrack plan E8): a GPX file goes through the
 * same ingest as the Companion's points. Bare responses (ADR 0001).
 *
 * The file is spooled to a temp file while it streams in (`spool.ts`), judged on the way
 * (a non-JSON file past 25 MB is aborted) and removed when the job ends: its name is a
 * label, nothing on the server is named after it. One file per
 * request, at most `TRACK_IMPORT_MAX_BYTES` (200 MB, and 25 MB for the XML formats —
 * `assertImportSize`); the work runs as a job the client
 * polls (`GET /jobs/:id`), since a large file outlasts a request.
 *
 * Tiers: starting an import is `on` (new capture); the list and a delete are
 * `held` — TravTrack off still lets an account see and remove what it has.
 *
 * The Dawarich copy (plan L6) lives here too: started, resumed and stopped by
 * the user only — nothing starts it on its own — through the account's OWN
 * Dawarich connection, which is only ever read. Starting and resuming are
 * `on`; its state and stop are `held`. Deleting the copy is deleting its
 * import (`DELETE /travtrack/imports/:id`).
 */

const router = Router();

function route(fn: (req: AuthRequest, res: Response) => Promise<void>) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    void fn(req, res).catch(next);
  };
}

const fileUpload = createMulter({
  storage: spoolStorage(),
  limits: { fileSize: TRACK_IMPORT_MAX_BYTES, files: 1, fields: 5, fieldSize: 1024, parts: 8 },
});

/** Accounts whose upload body is being taken right now. */
const uploading = new Set<string>();
const MAX_CONCURRENT_UPLOADS = 3;
const UPLOAD_IDLE_MS = 60_000;

/**
 * Refuses an upload before its body is read: an import of this account is
 * already running (409), or the reader's line is full (503). The connection is
 * closed with the answer, so the rest of a large body is not taken.
 */
function refuseEarly(req: AuthRequest, res: Response, next: NextFunction): void {
  const userId = req.userId!;
  void (async () => {
    // The account's own running import first: with the instance's imports full
    // it would otherwise read as the instance being busy (503) instead of 409.
    const running = () =>
      new AppError("An import is running already", 409, "TRAVTRACK_IMPORT_RUNNING");
    if (uploading.has(userId)) throw running();
    if (readerQueueFull() || fileImportsFull() || uploading.size >= MAX_CONCURRENT_UPLOADS) {
      if (await hasLiveImport(userId)) throw running();
      throw busy();
    }
    // One body at a time per account, and a handful on the instance: capacity is
    // reserved here, before the first byte of a file is read, and released with the response.
    // Reserved synchronously, before the await below, so two requests cannot both pass.
    uploading.add(userId);
    res.once("close", () => uploading.delete(userId));
    // A slot is instance-wide, so a body that stalls must not hold it: an upload
    // idle for a minute is cut, which closes the response and frees the slot.
    req.setTimeout(UPLOAD_IDLE_MS, () => req.destroy());
    if (await hasLiveImport(userId)) throw running();
  })().then(
    () => next(),
    (err: unknown) => {
      res.set("Connection", "close");
      next(err);
    }
  );
}

/** One `file` part, or a refusal by code: an oversized file is 413, anything else malformed 400. */
function oneFile(req: Request, res: Response, next: NextFunction): void {
  fileUpload.single("file")(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof AppError) return next(err);
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return next(new AppError("The file is too large", 413, "TRACK_FILE_TOO_LARGE"));
    }
    return next(new AppError("The upload could not be read", 400, "VALIDATION_FAILED"));
  });
}

/** POST /travtrack/imports — multipart `file` (GPX, Google Timeline JSON, GeoJSON, KML, TCX) → 202 `{ jobId, importId }`. */
router.post(
  "/travtrack/imports",
  authenticate,
  travTrackTier("on"),
  requireWriteScope,
  rejectDemo,
  travTrackImportLimiter,
  refuseEarly,
  oneFile,
  route(async (req, res) => {
    const file = req.file;
    if (!file) throw new AppError("No file was uploaded", 400, "VALIDATION_FAILED");
    const started = await startGpxImport(req.userId!, {
      path: file.path,
      size: file.size,
      originalName: file.originalname,
    });
    logger.info({ operation: "travtrack.import.start", importId: started.importId });
    res.status(202).json(started);
  })
);

/** POST /travtrack/imports/dawarich — `{ fromDay?, untilDay? }` → 202 `{ jobId, importId }`. */
router.post(
  "/travtrack/imports/dawarich",
  authenticate,
  travTrackTier("on"),
  requireWriteScope,
  rejectDemo,
  travTrackImportLimiter,
  route(async (req, res) => {
    const range = travTrackDawarichCopySchema.parse(req.body ?? {});
    const started = await startDawarichCopy(req.userId!, range);
    logger.info({ operation: "travtrack.dawarichCopy.start", importId: started.importId });
    res.status(202).json(started);
  })
);

/** GET /travtrack/imports/dawarich — the copy, its report per month, and the connection it may use. */
router.get(
  "/travtrack/imports/dawarich",
  authenticate,
  travTrackTier("held"),
  route(async (req, res) => {
    res.json(await getDawarichCopy(req.userId!));
  })
);

/** POST /travtrack/imports/dawarich/resume — on from the checkpoint → 202 `{ jobId, importId }`. */
router.post(
  "/travtrack/imports/dawarich/resume",
  authenticate,
  travTrackTier("on"),
  requireWriteScope,
  rejectDemo,
  travTrackImportLimiter,
  route(async (req, res) => {
    const started = await resumeDawarichCopy(req.userId!);
    logger.info({ operation: "travtrack.dawarichCopy.resume", importId: started.importId });
    res.status(202).json(started);
  })
);

/** POST /travtrack/imports/dawarich/stop — pauses the running copy; answers its state. */
router.post(
  "/travtrack/imports/dawarich/stop",
  authenticate,
  travTrackTier("held"),
  requireWriteScope,
  rejectDemo,
  route(async (req, res) => {
    const userId = req.userId!;
    await stopDawarichCopy(userId);
    logger.info({ operation: "travtrack.dawarichCopy.stop" });
    res.json(await getDawarichCopy(userId));
  })
);

/**
 * POST /travtrack/imports/:id/resume (after the /dawarich routes, which `:id` would shadow) — multipart `file`, the same file again → 202
 * `{ jobId, importId }`. A `partial`, `failed` or `interrupted` file import goes on under
 * its own origin: at its cursor when the file is the one it started with, else from the
 * start, the points it stored already answering as duplicates.
 */
router.post(
  "/travtrack/imports/:id/resume",
  authenticate,
  travTrackTier("on"),
  requireWriteScope,
  rejectDemo,
  travTrackImportLimiter,
  refuseEarly,
  oneFile,
  route(async (req, res) => {
    const file = req.file;
    if (!file) throw new AppError("No file was uploaded", 400, "VALIDATION_FAILED");
    const started = await startGpxImport(
      req.userId!,
      { path: file.path, size: file.size, originalName: file.originalname },
      { resumeOf: String(req.params.id) }
    );
    logger.info({ operation: "travtrack.import.resume", importId: started.importId });
    res.status(202).json(started);
  })
);

/** GET /travtrack/imports — the account's imports, newest first, each with its points' count. */
router.get(
  "/travtrack/imports",
  authenticate,
  travTrackTier("held"),
  route(async (req, res) => {
    const userId = req.userId!;
    const rows = await listTravTrackImports(userId);
    const counts = await prisma.travTrackPoint.groupBy({
      by: ["origin"],
      where: { userId, origin: { in: rows.map((r) => importOrigin(r.kind, r.id)) } },
      _count: { _all: true },
    });
    const countOf = new Map(counts.map((c) => [c.origin, c._count._all]));
    res.json({
      imports: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        fileName: r.fileName,
        status: r.status,
        report: r.report ?? null,
        cursor: r.cursor,
        pointCount: countOf.get(importOrigin(r.kind, r.id)) ?? 0,
        fromAt: r.fromAt?.toISOString() ?? null,
        toAt: r.toAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
        finishedAt: r.finishedAt?.toISOString() ?? null,
      })),
    });
  })
);

/** DELETE /travtrack/imports/:id — the import's points go, its row stays as `cancelled`. */
router.delete(
  "/travtrack/imports/:id",
  authenticate,
  travTrackTier("held"),
  requireWriteScope,
  rejectDemo,
  route(async (req, res) => {
    const { deleted } = await deleteTravTrackImport(req.userId!, String(req.params.id));
    logger.info({ operation: "travtrack.import.delete", deleted });
    res.json({ deleted });
  })
);

export default router;
