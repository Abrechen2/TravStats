import { Router, Response, NextFunction } from "express";
import { authenticate, AuthRequest } from "../middleware/auth";
import { settingsLimiter } from "../middleware/rateLimit";
import { prisma } from "../db";
import "../services/backgroundTasks/providers";
import { listBackgroundTasks } from "../services/backgroundTasks/registry";

/**
 * "Hintergrundaufgaben" (`/api/v1/background-tasks`). Enveloped response family (ADR 0001).
 * Read-only and from stored state: it never starts or advances a task.
 */
const router = Router();

router.use(settingsLimiter);
router.use(authenticate);

async function callerIsAdmin(req: AuthRequest): Promise<boolean> {
  if (req.apiToken && req.apiToken.scope !== "admin") return false;
  const user = await prisma.user.findUnique({
    where: { id: req.userId! },
    select: { isAdmin: true },
  });
  return user?.isAdmin === true;
}

router.get("/", async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const tasks = await listBackgroundTasks({
      userId: req.userId!,
      isAdmin: await callerIsAdmin(req),
      now: new Date(),
    });
    res.json({ success: true, data: { tasks } });
  } catch (error) {
    next(error);
  }
});

export default router;
