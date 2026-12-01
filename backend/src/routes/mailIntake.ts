/**
 * Mail intake (forgejo#313): booking mails arrive by themselves. Mounted at
 * `/api/v1/mail-intake`. Bare response family (ADR 0001).
 *
 * The user's own routes sit at the top level; the instance mailbox behind the
 * forwarding addresses is admin-only under `/instance`. Everything is off until
 * a mailbox is saved AND switched on, and the admin can switch the whole
 * service off like any other external service.
 */
import { Router, Response, NextFunction } from "express";
import rateLimit from "express-rate-limit";

import { authenticate, requireAdmin, requireWriteScope, AuthRequest } from "../middleware/auth";
import { rejectDemoWrites } from "../middleware/demoGuard";
import { userOrIpKey } from "../middleware/rateLimit";
import { AppError } from "../middleware/errorHandler";
import {
  idParamsSchema,
  instanceSourceBodySchema,
  personalSourceBodySchema,
  senderBodySchema,
  fileOriginalBodySchema,
  scanBodySchema,
  candidateIdsBodySchema,
  ignoreBodySchema,
  dismissBodySchema,
  ruleBodySchema,
  excludedParamsSchema,
} from "../schemas/mailIntake";
import {
  acceptAttach,
  blockSenderOf,
  listExcluded,
  restoreExcluded,
} from "../services/mailIntake/exclusions";
import { addRule, deleteRule, listRules } from "../services/mailIntake/classify/rules";
import { cancelScan, startScan } from "../services/mailIntake/mailboxScan";
import { suggestAuthservId } from "../services/mailIntake/authservSuggestion";
import { ignoreCandidates, listCandidates, startImport } from "../services/mailIntake/candidates";
import { prisma } from "../db";
import {
  allowSenderOf,
  buildInbox,
  dismissMessage,
  fileOriginalWithEntry,
  retryMessage,
} from "../services/mailIntake/inbox";
import { runSource } from "../services/mailIntake/runSource";
import resultsRouter from "./mailIntake/results";
import {
  addSender,
  buildStatus,
  deleteSource,
  issueAddress,
  offFor,
  removeSender,
  revokeAddress,
  saveSource,
  testSource,
  viewOf,
} from "../services/mailIntake/sourceSettings";

const router = Router();
router.use(authenticate);
router.use((req: AuthRequest, res: Response, next: NextFunction) =>
  req.method === "GET" ? next() : requireWriteScope(req, res, next)
);
router.use(rejectDemoWrites);
// Mail import results (spec 2026-11-30): the run, its results and their actions.
router.use(resultsRouter);

/** "Jetzt prüfen" and "Verbindung testen" open a socket to a third party: bounded per user. */
const connectLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many mailbox checks, please try again later" },
  keyGenerator: userOrIpKey,
});

type Handler = (req: AuthRequest, res: Response) => Promise<void>;
const wrap =
  (handler: Handler) =>
  (req: AuthRequest, res: Response, next: NextFunction): void => {
    handler(req, res).catch(next);
  };

async function assertAllowed(userId: string): Promise<void> {
  if ((await offFor(userId)) !== null) {
    throw new AppError("Mail intake is switched off for this account", 409, "MAIL_INTAKE_OFF");
  }
}

router.get(
  "/",
  wrap(async (req, res) => void res.json(await buildStatus(req.userId!)))
);

router.put(
  "/source",
  wrap(async (req, res) => {
    await assertAllowed(req.userId!);
    const body = personalSourceBodySchema.parse(req.body);
    res.json(await saveSource(req.userId!, body));
  })
);

router.get(
  "/source/authserv-suggestion",
  wrap(async (req, res) => {
    await assertAllowed(req.userId!);
    res.json({ suggestion: await suggestAuthservId(req.userId!) });
  })
);

router.delete(
  "/source",
  wrap(async (req, res) => {
    await deleteSource(req.userId!);
    res.json({ ok: true });
  })
);

router.post(
  "/source/test",
  connectLimiter,
  wrap(async (req, res) => {
    await assertAllowed(req.userId!);
    res.json(await testSource(req.userId!));
  })
);

router.post(
  "/source/run",
  connectLimiter,
  wrap(async (req, res) => {
    await assertAllowed(req.userId!);
    const source = await prisma.mailIntakeSource.findUnique({ where: { userId: req.userId! } });
    if (!source) throw new AppError("No mailbox is set up", 404, "MAIL_SOURCE_NOT_FOUND");
    const result = await runSource(source.id);
    res.json({
      ran: result.ran,
      skipped: result.skipped ?? null,
      error: result.error ?? null,
      seen: result.seen,
      proposed: result.proposed,
      filtered: result.filtered,
    });
  })
);

router.post(
  "/address",
  wrap(async (req, res) => {
    await assertAllowed(req.userId!);
    res.json({ address: await issueAddress(req.userId!) });
  })
);

router.delete(
  "/address",
  wrap(async (req, res) => {
    await revokeAddress(req.userId!);
    res.json({ address: null });
  })
);

router.post(
  "/senders",
  wrap(async (req, res) => {
    await addSender(req.userId!, senderBodySchema.parse(req.body).address);
    res.json(await buildStatus(req.userId!));
  })
);

router.delete(
  "/senders/:id",
  wrap(async (req, res) => {
    await removeSender(req.userId!, idParamsSchema.parse(req.params).id);
    res.json(await buildStatus(req.userId!));
  })
);

router.get(
  "/inbox",
  wrap(async (req, res) => void res.json(await buildInbox(req.userId!)))
);

router.post(
  "/messages/:id/dismiss",
  wrap(async (req, res) => {
    const { reason } = dismissBodySchema.parse(req.body ?? {});
    const learned = await dismissMessage(req.userId!, idParamsSchema.parse(req.params).id, reason);
    res.json({ ok: true, learned });
  })
);

router.post(
  "/messages/:id/retry",
  wrap(async (req, res) => {
    await retryMessage(req.userId!, idParamsSchema.parse(req.params).id);
    res.json({ ok: true });
  })
);

router.post(
  "/messages/:id/file-original",
  wrap(async (req, res) => {
    const { openedAt } = fileOriginalBodySchema.parse(req.body);
    const entry = await fileOriginalWithEntry(
      req.userId!,
      idParamsSchema.parse(req.params).id,
      new Date(openedAt)
    );
    res.json({ entry });
  })
);

router.post(
  "/messages/:id/allow-sender",
  wrap(async (req, res) => {
    await allowSenderOf(req.userId!, idParamsSchema.parse(req.params).id);
    res.json({ ok: true });
  })
);

// ---- "Postfach durchsuchen" ------------------------------------------------------------------

const dayStart = (value: string | undefined): Date | null =>
  value ? new Date(`${value}T00:00:00.000Z`) : null;

router.post(
  "/scan",
  connectLimiter,
  wrap(async (req, res) => {
    await assertAllowed(req.userId!);
    const body = scanBodySchema.parse(req.body ?? {});
    const job = await startScan(req.userId!, {
      since: dayStart(body.since),
      before: dayStart(body.before),
      resume: body.resume,
    });
    res.status(202).json({ jobId: job.id });
  })
);

router.post(
  "/scan/cancel",
  wrap(async (req, res) => {
    await cancelScan(req.userId!);
    res.json({ ok: true });
  })
);

router.get(
  "/candidates",
  wrap(async (req, res) => void res.json(await listCandidates(req.userId!)))
);

router.post(
  "/candidates/import",
  connectLimiter,
  wrap(async (req, res) => {
    await assertAllowed(req.userId!);
    const { ids } = candidateIdsBodySchema.parse(req.body);
    const job = await startImport(req.userId!, ids);
    res.status(202).json({ jobId: job.id });
  })
);

router.post(
  "/candidates/ignore",
  wrap(async (req, res) => {
    const { ids, reason } = ignoreBodySchema.parse(req.body);
    res.json(await ignoreCandidates(req.userId!, ids, reason));
  })
);

// ---- excluded mails and the user's sender rules ----------------------------------------------

router.get(
  "/excluded",
  wrap(async (req, res) => void res.json(await listExcluded(req.userId!)))
);

router.post(
  "/excluded/:kind/:id/import",
  connectLimiter,
  wrap(async (req, res) => {
    await assertAllowed(req.userId!);
    const { kind, id } = excludedParamsSchema.parse(req.params);
    res.json(await restoreExcluded(req.userId!, kind, id));
  })
);

router.post(
  "/excluded/message/:id/attach",
  wrap(async (req, res) => {
    await acceptAttach(req.userId!, idParamsSchema.parse(req.params).id);
    res.json({ ok: true });
  })
);

router.post(
  "/excluded/:kind/:id/block",
  wrap(async (req, res) => {
    const { kind, id } = excludedParamsSchema.parse(req.params);
    res.json({ rule: await blockSenderOf(req.userId!, kind, id) });
  })
);

router.get(
  "/rules",
  wrap(async (req, res) => void res.json({ rules: await listRules(req.userId!) }))
);

router.post(
  "/rules",
  wrap(async (req, res) => {
    const { effect, value } = ruleBodySchema.parse(req.body);
    res.json({ rule: await addRule(req.userId!, effect, value) });
  })
);

router.delete(
  "/rules/:id",
  wrap(async (req, res) => {
    await deleteRule(req.userId!, idParamsSchema.parse(req.params).id);
    res.json({ ok: true });
  })
);

// ---- the instance mailbox (admin) ------------------------------------------------------------

router.get(
  "/instance",
  requireAdmin,
  wrap(async (_req, res) => {
    const source = await prisma.mailIntakeSource.findFirst({ where: { userId: null } });
    res.json({ source: source ? viewOf(source) : null });
  })
);

router.put(
  "/instance",
  requireAdmin,
  wrap(async (req, res) => {
    const body = instanceSourceBodySchema.parse(req.body);
    res.json({ source: await saveSource(null, body) });
  })
);

router.delete(
  "/instance",
  requireAdmin,
  wrap(async (_req, res) => {
    await deleteSource(null);
    res.json({ ok: true });
  })
);

router.post(
  "/instance/test",
  requireAdmin,
  connectLimiter,
  wrap(async (_req, res) => void res.json(await testSource(null)))
);

export default router;
