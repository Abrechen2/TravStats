import { Router, type NextFunction, type Response } from "express";

import { authenticate, type AuthRequest } from "../../middleware/auth";
import { readYearQuery } from "../../utils/stats/domainYear";
import { loadTripStats } from "../../services/trips/tripFigures";

/**
 * `GET /trips/stats?year=` — the trip figures the Companion used to add up from the list (S1):
 * how many, how many days, the average and the longest. Registered before `GET /trips/:id`.
 */
const router = Router();

router.get(
  "/trips/stats",
  authenticate,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const year = readYearQuery(req.query, res);
      if (year === null) return;
      res.json(await loadTripStats(req.userId!, year));
    } catch (error) {
      next(error);
    }
  }
);

export default router;
