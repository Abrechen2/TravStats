import { Router, type NextFunction, type Response } from "express";

import { authenticate, requireWriteScope, type AuthRequest } from "../../middleware/auth";
import { rejectDemo } from "../../middleware/demoGuard";
import { travTrackLegModeLimiter } from "../../middleware/travTrackViewLimits";
import { z } from "../../schemas/zod";
import { applyRecut, previewRecut, undoRecut } from "../../services/travtrack/travelDay/recut";
import { travTrackTier } from "../travtrack/gate";

/**
 * The per-trip re-cut of the travel-local day (ADR 0004 §8). Bare family (ADR 0001). The trip's
 * OWNER only: the day rule is the owner's decision about the owner's own track, a recipient of a
 * shared trip meets a 404, and the span is never part of what sharing copies.
 */

const router = Router();

const idParams = z.object({ id: z.string().uuid() });
const body = z.discriminatedUnion("dryRun", [
  z.object({ dryRun: z.literal(true) }),
  z.object({ dryRun: z.literal(false), fingerprint: z.string().min(1).max(64) }),
]);

router.post(
  "/trips/:id/day-rule/recut",
  authenticate,
  travTrackTier("on"),
  requireWriteScope,
  rejectDemo,
  travTrackLegModeLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = idParams.parse(req.params);
      const input = body.parse(req.body);
      if (input.dryRun) {
        res.json(await previewRecut(req.userId!, id));
        return;
      }
      const outcome = await applyRecut(req.userId!, id, input.fingerprint);
      if (!outcome.applied) {
        res.json({ changed: 0 });
        return;
      }
      res.status(202).json({ changed: outcome.changed });
    } catch (error) {
      next(error);
    }
  }
);

router.delete(
  "/trips/:id/day-rule/recut",
  authenticate,
  travTrackTier("on"),
  requireWriteScope,
  rejectDemo,
  travTrackLegModeLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = idParams.parse(req.params);
      res.json(await undoRecut(req.userId!, id));
    } catch (error) {
      next(error);
    }
  }
);

export default router;
