/**
 * Stays — the episodes of a lodging.
 *
 * Split out of `routes/lodging.ts` on 2026-09-15 to bring it back under the
 * 800-line limit, and the seam holds on its own: a lodging is a PLACE, a stay
 * is a visit to it. The two have different lifetimes, different validation and
 * different money (a stay carries the price, the lodging does not).
 *
 * Paths are unchanged and nested under `/:id`, mounted from the lodging router
 * so Express matches in exactly the order it did before.
 */

import { propagateDelete, shareSnapshot } from "../../services/sharing/propagate";
import { Router, Response, NextFunction } from "express";

import { prisma } from "../../db";
import { AuthRequest } from "../../middleware/auth";
import { AppError } from "../../middleware/errorHandler";
import { fileReceipts, takeDocumentIds } from "../../services/documents/documentService";
import { createOnce, takeClientRef } from "../../services/sync/clientRef";
import { recheckAchievements } from "../../utils/achievements";
import { createStaySchema, updateStaySchema } from "../../schemas/lodging";
import logger from "../../utils/logger";
import { requireUser } from "../../middleware/auth";
import { createStayRecord, updateStayRecord } from "../../services/lodging/stayWrites";
import { stayTimeWarnings, withStayTimes } from "../../services/lodging/timesDto";

const router = Router();

// ---- Stay CRUD (nested under a lodging) ----

router.post("/:id/stays", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const lodging = await prisma.lodging.findFirst({ where: { id: req.params.id, userId } });
    if (!lodging) throw new AppError("Lodging not found", 404);

    // An outbox replay carries the key it minted (forgejo#283); the lodging
    // is part of what makes two writes "the same".
    const { clientRef, rest: body } = takeClientRef(req.body);
    const { created, result: stay } = await createOnce({
      userId,
      clientRef,
      kind: "lodgingStay",
      payload: { lodgingId: lodging.id, body },
      create: async (claim) => {
        const parsed = createStaySchema.safeParse(body);
        // The ZodError itself (-> `code: VALIDATION_FAILED`), not its JSON
        // `.message`, which the stay editor used to print verbatim.
        if (!parsed.success) throw parsed.error;
        const documentIds = await takeDocumentIds(userId, body);
        // The whole write — references, price, FX, derived status/rating — lives
        // in `services/lodging/stayWrites.ts`, shared with the spreadsheet import.
        // The key and the documents commit with the stay.
        return createStayRecord(
          userId,
          lodging.id,
          parsed.data,
          { viaToken: Boolean(req.apiToken) },
          async (tx, id) => {
            await claim(tx, id);
            await fileReceipts(tx, userId, documentIds, { type: "lodgingStay", id });
          }
        );
      },
      replay: (id) =>
        prisma.lodgingStay.findFirst({ where: { id, userId, lodgingId: lodging.id } }),
    });

    if (created) {
      await recheckAchievements(userId, "lodging");
      logger.info({
        operation: "lodging_stay_create",
        stayId: stay.id,
        lodgingId: lodging.id,
        userId,
      });
    }
    res
      .status(created ? 201 : 200)
      .json({ success: true, data: withStayTimes(stay), timeWarnings: stayTimeWarnings(stay) });
  } catch (err) {
    next(err);
  }
});

router.patch("/:id/stays/:stayId", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const lodging = await prisma.lodging.findFirst({ where: { id: req.params.id, userId } });
    if (!lodging) throw new AppError("Lodging not found", 404);

    const stay = await prisma.lodgingStay.findFirst({
      where: { id: req.params.stayId, lodgingId: lodging.id, userId },
    });
    if (!stay) throw new AppError("Stay not found", 404);

    const parsed = updateStaySchema.safeParse(req.body);
    if (!parsed.success) throw parsed.error;
    // Shared with the spreadsheet import — see `services/lodging/stayWrites.ts`.
    const updated = await updateStayRecord(
      userId,
      stay,
      parsed.data,
      "typed",
      Boolean(req.apiToken)
    );

    await recheckAchievements(userId, "lodging");
    res.json({
      success: true,
      data: withStayTimes(updated),
      timeWarnings: stayTimeWarnings(updated),
    });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id/stays/:stayId", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const lodging = await prisma.lodging.findFirst({ where: { id: req.params.id, userId } });
    if (!lodging) throw new AppError("Lodging not found", 404);

    const stay = await prisma.lodgingStay.findFirst({
      where: { id: req.params.stayId, lodgingId: lodging.id, userId },
    });
    if (!stay) throw new AppError("Stay not found", 404);

    await prisma.$transaction(async (tx) => {
      const gone = await shareSnapshot(tx, "lodgingStay", stay.id);
      await tx.lodgingStay.delete({ where: { id: stay.id } });
      await propagateDelete(tx, userId, gone);
    });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

export default router;
