import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";

import { authenticate, requireWriteScope, type AuthRequest } from "../middleware/auth";
import { rejectDemo } from "../middleware/demoGuard";
import { statsLimiter } from "../middleware/rateLimit";
import {
  CHOICE_ROWS,
  confirmZoneCompletion,
  undoZoneCompletion,
  zoneCompletionCard,
} from "../services/zoneCompletion/card";
import { createDryRun } from "../services/zoneCompletion/dryRun";
import { zoneCompletionState } from "../services/zoneCompletion/state";

/**
 * `/api/v1/zone-completion` — the zone completion of the caller's own entries (spec
 * 2026-12-11-zone-completeness, job 2). `GET /card` is the one inbox card, `GET /state` the
 * background-task entry, `POST /dry-run` looks again, `POST /runs/:id/confirm` applies exactly
 * the rows the card showed (its `confirmToken`) plus the entries the account picked an answer for, `POST /runs/:id/undo` restores them. Enveloped.
 */
const router = Router();
router.use(authenticate);
router.use(requireWriteScope);

const runParams = z.object({ id: z.string().uuid() });
const MAX_CHOICES = CHOICE_ROWS * 6;
const confirmBody = z.object({
  token: z.string().regex(/^[0-9a-f]{64}$/),
  /** The account's picks for entries offered one by one: run row id → answer key. */
  choices: z
    .record(z.string().uuid(), z.string().min(1).max(200))
    .refine((c) => Object.keys(c).length <= MAX_CHOICES)
    .optional(),
  /** Also take the default answer of the offered entries the card did not list (more than `CHOICE_ROWS` in a section). */
  includeUnseen: z.boolean().optional(),
});

const CONFIRM_ERRORS = {
  notFound: [404, "RUN_NOT_FOUND"],
  notOpen: [409, "RUN_NOT_OPEN"],
  tokenMismatch: [409, "CONFIRM_TOKEN_MISMATCH"],
  invalidChoice: [400, "INVALID_CHOICE"],
  nothingToWrite: [409, "NOTHING_TO_WRITE"],
} as const;

const UNDO_ERRORS = {
  notFound: [404, "RUN_NOT_FOUND"],
  notUndoable: [409, "RUN_NOT_UNDOABLE"],
} as const;

router.get(
  "/card",
  statsLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json({ success: true, data: await zoneCompletionCard(req.userId!) });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  "/state",
  statsLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json({ success: true, data: await zoneCompletionState(req.userId!) });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  "/dry-run",
  rejectDemo,
  statsLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await createDryRun(req.userId!);
      if (outcome.kind === "busy") {
        res.status(409).json({ success: false, error: "A run is in progress", code: "RUN_BUSY" });
        return;
      }
      res.json({ success: true, data: await zoneCompletionCard(req.userId!) });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  "/runs/:id/confirm",
  rejectDemo,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = runParams.parse(req.params);
      const { token, choices, includeUnseen } = confirmBody.parse(req.body ?? {});
      const outcome = await confirmZoneCompletion(req.userId!, id, token, choices, {
        includeUnseen,
      });
      if (outcome !== "started") {
        const [status, code] = CONFIRM_ERRORS[outcome];
        res.status(status).json({ success: false, error: code, code });
        return;
      }
      res.status(202).json({ success: true, data: await zoneCompletionState(req.userId!) });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  "/runs/:id/undo",
  rejectDemo,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = runParams.parse(req.params);
      const outcome = await undoZoneCompletion(req.userId!, id);
      if (outcome !== "started") {
        const [status, code] = UNDO_ERRORS[outcome];
        res.status(status).json({ success: false, error: code, code });
        return;
      }
      res.status(202).json({ success: true, data: await zoneCompletionState(req.userId!) });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
