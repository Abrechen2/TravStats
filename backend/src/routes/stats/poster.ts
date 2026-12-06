/**
 * `GET /stats/poster?year=` — the sea, stay and place poster figures of one year
 * (`services/stats/posterYear.ts`). Bare family, like the rest of `/stats`.
 */
import { Router, Response, NextFunction } from "express";
import { z } from "zod";
import { AuthRequest } from "../../middleware/auth";
import { buildPosterYear } from "../../services/stats/posterYear";

const router = Router();

/** A poster is ONE year's; unlike the other `?year=` routes there is no lifetime view. */
export const posterQuerySchema = z.object({
  year: z.coerce.number().int().min(1900).max(2100),
});

router.get(
  "/poster",
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = posterQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid query parameters", details: parsed.error.issues });
        return;
      }
      res.json(await buildPosterYear(req.userId!, parsed.data.year));
    } catch (error) {
      next(error);
    }
  }
);

export default router;
