import { Router, Response, NextFunction } from "express";

import { authenticate, requireWriteScope, AuthRequest } from "../middleware/auth";
import { appPingLimiter } from "../middleware/appPingRateLimit";
import { AppError } from "../middleware/errorHandler";
import { appPingEraseSchema, appPingSchema } from "../schemas/appPing";
import { forwardAppInstallErasure, forwardAppPing } from "../services/usageStats/appPing";

/**
 * `POST /api/v1/app-ping` — the paired Companion's anonymous usage ping. The server only
 * relays it to the stats receiver (and only under the instance's usage-statistics consent,
 * see `forwardAppPing`); it keeps and logs nothing. The answer is 204 whether or not it was
 * forwarded: the phone must not learn the instance's telemetry choice or retry on it.
 */
const router = Router();

router.use(authenticate);
router.use(requireWriteScope);
router.use(appPingLimiter);

router.post("/", (req: AuthRequest, res: Response, next: NextFunction): void => {
  try {
    const parsed = appPingSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError("Invalid app ping", 400);
    }
    // Fire and forget: the phone never waits on the receiver.
    void forwardAppPing(parsed.data);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

// DELETE — the phone's consent withdrawal; relayed as an erasure of its row at the receiver.
router.delete("/", (req: AuthRequest, res: Response, next: NextFunction): void => {
  try {
    const parsed = appPingEraseSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError("Invalid app ping erasure", 400);
    }
    void forwardAppInstallErasure(parsed.data.install_id);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

export default router;
