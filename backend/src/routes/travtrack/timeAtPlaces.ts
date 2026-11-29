import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";

import { authenticate, requireWriteScope, type AuthRequest } from "../../middleware/auth";
import { AppError } from "../../middleware/errorHandler";
import { runHeavyJob } from "../../services/jobs/heavySlot";
import { rebuildTimeAtPlaces } from "../../services/timeAtPlaces/rebuild";
import {
  freshnessOf,
  timeAtPlacesStats,
  timeAtPlacesYears,
} from "../../services/timeAtPlaces/stats";
import logger from "../../utils/logger";
import { travTrackTier } from "./gate";

/**
 * Time at places (spec 2026-11-29-time-at-places): the statistics read the
 * stored day totals; the rebuild queues the same work the nightly job does,
 * for one account. Bare (ADR 0001), like the rest of TravTrack.
 */

const router = Router();

function route(fn: (req: AuthRequest, res: Response) => Promise<void>) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    void fn(req, res).catch(next);
  };
}

/** One rebuild of an account takes this many days at most; the nightly run continues. */
export const ON_DEMAND_DAYS = 400;

const yearQuery = z.object({
  year: z.union([z.literal("all"), z.coerce.number().int().min(1970).max(2100)]).default("all"),
});

router.get(
  "/time-at-places/years",
  authenticate,
  travTrackTier("held"),
  route(async (req, res) => {
    res.json(await timeAtPlacesYears(req.userId!));
  })
);

router.get(
  "/time-at-places/stats",
  authenticate,
  travTrackTier("held"),
  route(async (req, res) => {
    const parsed = yearQuery.safeParse(req.query);
    if (!parsed.success) throw new AppError("validation", 400, "VALIDATION_FAILED", "year");
    res.json(await timeAtPlacesStats(req.userId!, parsed.data.year));
  })
);

router.post(
  "/time-at-places/rebuild",
  authenticate,
  travTrackTier("on"),
  requireWriteScope,
  route(async (req, res) => {
    const userId = req.userId!;
    // In the heavy slot, like the nightly run; the page polls `freshness`.
    void runHeavyJob(`timeAtPlaces:${userId}`, () =>
      rebuildTimeAtPlaces(userId, { maxDays: ON_DEMAND_DAYS })
    ).catch((error) => logger.warn({ operation: "time_at_places_rebuild_failed", error }));
    const freshness = await freshnessOf(userId);
    res.status(202).json({ queued: true, pendingDays: freshness.pendingDays });
  })
);

export default router;
