/**
 * Mail import results (spec docs/superpowers/specs/2026-11-30-mail-import-results.md): a run
 * evaluates mails into results, each with the actions it allows. Mounted inside the mail-intake
 * router (`/api/v1/mail-intake`), which authenticates, checks the write scope and refuses the
 * demo account. Bare response family (ADR 0001).
 */
import { Router, type NextFunction, type Response } from "express";
import rateLimit from "express-rate-limit";

import type { AuthRequest } from "../../middleware/auth";
import { userOrIpKey } from "../../middleware/rateLimit";
import { AppError } from "../../middleware/errorHandler";
import {
  assignBodySchema,
  createBodySchema,
  dismissResultBodySchema,
  emptyBodySchema,
  importJobBodySchema,
  jobParamsSchema,
  pageQuerySchema,
  resultParamsSchema,
  undoBodySchema,
} from "../../schemas/mailImportResults";
import { viewMail } from "../../services/mailIntake/results/mailView";
import { getRun, startResultsRun } from "../../services/mailIntake/results/run";
import {
  AlreadyRecordedAnswer,
  performAction,
  undoAction,
  type MutatingAction,
} from "../../services/mailIntake/results/actions";
import {
  listOpenResults,
  listRunResults,
  retryResult,
  viewResult,
  viewRow,
} from "../../services/mailIntake/results/listing";

const router = Router();

/** A run downloads mails from a third party and may call the parser: bounded per user. */
const runLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many mail imports, please try again later" },
  keyGenerator: userOrIpKey,
});

type Handler = (req: AuthRequest, res: Response) => Promise<void>;
const wrap =
  (handler: Handler) =>
  (req: AuthRequest, res: Response, next: NextFunction): void => {
    handler(req, res).catch(next);
  };

router.post(
  "/import-jobs",
  runLimiter,
  wrap(async (req, res) => {
    const body = importJobBodySchema.parse(req.body ?? {});
    res.status(202).json(await startResultsRun(req.userId!, body));
  })
);

router.get(
  "/import-jobs/:jobId/results",
  wrap(async (req, res) => {
    const { jobId } = jobParamsSchema.parse(req.params);
    const page = pageQuerySchema.parse(req.query);
    const run = await getRun(req.userId!, jobId);
    if (!run) throw new AppError("No such import run", 404, "MAIL_IMPORT_RUN_NOT_FOUND");
    res.json({ run, ...(await listRunResults(req.userId!, jobId, page)) });
  })
);

router.get(
  "/results",
  wrap(async (req, res) => {
    res.json(await listOpenResults(req.userId!, pageQuerySchema.parse(req.query)));
  })
);

router.post(
  "/results/undo",
  wrap(async (req, res) => {
    const { undoToken } = undoBodySchema.parse(req.body ?? {});
    const row = await undoAction(req.userId!, undoToken);
    res.json({ result: await viewRow(row) });
  })
);

router.get(
  "/results/:resultId",
  wrap(async (req, res) => {
    const { resultId } = resultParamsSchema.parse(req.params);
    res.json({ result: await viewResult(req.userId!, resultId) });
  })
);

router.get(
  "/results/:resultId/mail",
  wrap(async (req, res) => {
    const { resultId } = resultParamsSchema.parse(req.params);
    res.json(await viewMail(req.userId!, resultId));
  })
);

const ACTION_ROUTES: Array<[string, MutatingAction, { parse(body: unknown): object }]> = [
  ["attach", "attach", emptyBodySchema],
  ["create", "create", createBodySchema],
  ["assign", "assign", assignBodySchema],
  ["apply-update", "applyUpdate", emptyBodySchema],
  ["apply-cancellation", "applyCancellation", emptyBodySchema],
  ["dismiss", "dismiss", dismissResultBodySchema],
];

for (const [path, action, schema] of ACTION_ROUTES) {
  router.post(
    `/results/:resultId/${path}`,
    wrap(async (req, res) => {
      const { resultId } = resultParamsSchema.parse(req.params);
      const body = schema.parse(req.body ?? {});
      let answer;
      try {
        answer = await performAction(req.userId!, resultId, action, body);
      } catch (error) {
        if (!(error instanceof AlreadyRecordedAnswer)) throw error;
        res
          .status(409)
          .json({ error: error.message, code: "ALREADY_RECORDED", entry: error.entry });
        return;
      }
      res.json({
        result: await viewRow(answer.row),
        entry: answer.entry,
        undoToken: answer.undoToken,
      });
    })
  );
}

router.post(
  "/results/:resultId/retry",
  runLimiter,
  wrap(async (req, res) => {
    const { resultId } = resultParamsSchema.parse(req.params);
    emptyBodySchema.parse(req.body ?? {});
    res.status(202).json(await retryResult(req.userId!, resultId));
  })
);

export default router;
