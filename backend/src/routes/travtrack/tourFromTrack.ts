import { Router, type NextFunction, type Response } from "express";

import { authenticate, requireWriteScope, type AuthRequest } from "../../middleware/auth";
import { rejectDemo } from "../../middleware/demoGuard";
import { AppError } from "../../middleware/errorHandler";
import {
  travTrackLegModeLimiter,
  travTrackViewLimiter,
} from "../../middleware/travTrackViewLimits";
import { tourFromTrackBodySchema, tourSuggestQuerySchema } from "../../schemas/tourFromTrack";
import { PreviewError } from "../../services/travtrack/roadtrip/load";
import { createTourFromTrack } from "../../services/travtrack/tourFromTrack/create";
import {
  SuggestError,
  suggestForDay,
  suggestToHome,
} from "../../services/travtrack/tourFromTrack/suggest";
import { toDto } from "../trips/tourRoutes";
import logger from "../../utils/logger";
import { travTrackTier } from "./gate";

/**
 * "Tour aus Track" (spec 2026-12-03-tour-from-track). `GET …/suggest` answers
 * the span the dialog opens with (home-leave to home-return, else between the
 * longest standstills, or "bis nach Hause" from a set start); `POST` turns a
 * confirmed span into one tour or roadtrip. Bare (ADR 0001).
 */

const router = Router();

const PREVIEW_STATUS = {
  tooLong: 400,
  noPoints: 422,
  truncated: 422,
  tooFewStations: 422,
} as const;

function mapped(error: unknown): unknown {
  if (error instanceof PreviewError) {
    return new AppError(
      `Roadtrip preview failed: ${error.reason}`,
      PREVIEW_STATUS[error.reason],
      "TRAVTRACK_ROADTRIP_PREVIEW_FAILED",
      undefined,
      { reason: error.reason }
    );
  }
  if (error instanceof SuggestError) {
    return new AppError(
      `Tour suggestion failed: ${error.reason}`,
      422,
      "TRAVTRACK_TOUR_SUGGEST_FAILED",
      undefined,
      { reason: error.reason }
    );
  }
  return error;
}

router.get(
  "/travtrack/tour-from-track/suggest",
  authenticate,
  travTrackTier("on"),
  travTrackViewLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const q = tourSuggestQuerySchema.parse(req.query);
      res.json(
        "day" in q
          ? await suggestForDay(req.userId!, q.day, q.aroundMs ?? null)
          : await suggestToHome(req.userId!, q.fromMs)
      );
    } catch (error) {
      next(mapped(error));
    }
  }
);

router.post(
  "/travtrack/tour-from-track",
  authenticate,
  travTrackTier("on"),
  requireWriteScope,
  rejectDemo,
  travTrackLegModeLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = tourFromTrackBodySchema.parse(req.body);
      const made = await createTourFromTrack(req.userId!, body);
      logger.info({
        operation: "travtrack.tourFromTrack.create",
        routeId: made.route.id,
        kind: made.kind,
        stations: made.stationCount,
      });
      res.status(201).json({ route: toDto(made.route), kind: made.kind, legMode: made.legMode });
    } catch (error) {
      next(mapped(error));
    }
  }
);

export default router;
