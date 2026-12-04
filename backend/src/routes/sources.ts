import { Router, Response, NextFunction } from "express";
import { authenticate, AuthRequest } from "../middleware/auth";
import { settingsLimiter } from "../middleware/rateLimit";
import { prisma } from "../db";
import { buildSourcesOverview } from "../services/sources/overview";

/**
 * "Quellen & Automatik" (`/api/v1/sources`, spec 2026-12-04-sources-and-automation.md,
 * phase 2). Bare response family (ADR 0001). Read-only and from stored state only: it
 * never reads a calendar, a mailbox or a plugin, and never runs the suggestion engine,
 * so the settings page may open it as often as it likes.
 */
const router = Router();

router.use(settingsLimiter);
router.use(authenticate);

/** Admin-only fixes (the TravTrack offer, the service catalogue) for an admin session. */
async function callerIsAdmin(req: AuthRequest): Promise<boolean> {
  if (req.apiToken && req.apiToken.scope !== "admin") return false;
  const user = await prisma.user.findUnique({
    where: { id: req.userId! },
    select: { isAdmin: true },
  });
  return user?.isAdmin === true;
}

router.get(
  "/overview",
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await buildSourcesOverview(req.userId!, await callerIsAdmin(req)));
    } catch (error) {
      next(error);
    }
  }
);

export default router;
