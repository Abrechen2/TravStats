import { Router, type NextFunction, type Response } from "express";

import { authenticate, type AuthRequest } from "../middleware/auth";
import { currentZoneOf } from "../services/travtrack/travelDay/current";

/**
 * `GET /api/v1/time/current-zone` (ADR 0004): the zone the account's person is in right now,
 * why, and the date on that wall — the server's answer for a client that has no device zone.
 * Bare (ADR 0001). `X-Client-Zone` (the device's zone now), when valid, is source 1 for this
 * response's display fields only; nothing is stored and no status reads it.
 */

const router = Router();

router.get(
  "/current-zone",
  authenticate,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const header = req.header("x-client-zone");
      res.json(await currentZoneOf(req.userId!, { clientZone: header ?? null }));
    } catch (error) {
      next(error);
    }
  }
);

export default router;
