/**
 * "Postfach durchsuchen": a one-off walk over a whole personal folder (or a
 * date range) that lists the booking mails probably missing in TravStats.
 *
 * Headers only. Every UID is judged on its ENVELOPE (batched UID FETCH), by the
 * same pre-filter as the live intake; a private mail leaves nothing behind but
 * the skipped count. A booking mail already known (its reference in an entry,
 * its Message-ID taken) is counted as matched and not listed. The rest becomes a
 * candidate row holding header fields only — the mail is downloaded when, and
 * only when, the user imports it (`candidates.ts`).
 *
 * Every taken header is classified (`classify/`): a review request, a Meldeschein, a
 * loyalty statement or an advert lands in the excluded list with its reason instead of the
 * "probably missing" list, and the user's deny rules apply. Headers cannot show booking
 * evidence, so a booking-topic mail stays a candidate; the gate runs when it is imported.
 *
 * Durable and resumable (owner, 2026-11-29: "der Server hat den Auftrag vergessen"): the row
 * holds the folder's UIDVALIDITY, the snapshot's upper UID, the cursor, the counters and a
 * heartbeat, all written with every batch. A running row whose heartbeat is older than the
 * lease died with its process; `recoverScans` (at boot and on every poll) resumes it from the
 * cursor. The UI reads this row, not the in-memory job, so a restart loses nothing visible.
 * Writes are idempotent (one row per UID or Message-ID), so a batch replayed after a crash adds
 * nothing twice; a changed UIDVALIDITY starts the range over.
 */
import { prisma } from "../../db";
import { AppError } from "../../middleware/errorHandler";
import logger from "../../utils/logger";
import { startJob, type JobView } from "../jobs/jobRegistry";
import { classifyImapError } from "./errors";
import { imapFetcher, type MailFetcher, type MailSession } from "./mailFetcher";
import { guardedConnection, isServiceOff, reportedKind } from "./runSource";
import { brandOf, buildRules, judge, type HeaderInfo, type Verdict } from "./prefilter";
import { loadKnown, matchCandidate, type Known } from "./candidateMatch";
import { classifyMail, CLASSIFIER_VERSION } from "./classify/classifier";
import { decideScan } from "./classify/decide";
import { hasTravelEvidence } from "./classify/travelEvidence";
import { isPresent, loadPresence, type Presence } from "./candidatePresence";
import { loadRuleSet, ruleVerdict, type RuleSet } from "./classify/rules";
import { profileOf } from "./classify/senderProfiles";
import { recordExcludedCandidate } from "./excludedCandidate";
import { errorForLog } from "../../utils/logging/errorForLog";

/** UIDs per header FETCH during a scan. */
export const SCAN_BATCH = 500;
/** Breathing room between two header batches, so a scan never hogs the provider. */
export const SCAN_PAUSE_MS = 100;
/** A running scan writes its heartbeat at least this often. */
export const SCAN_HEARTBEAT_MS = 20_000;
/** A running row whose heartbeat is older than this is held by no process. */
export const SCAN_LEASE_MS = 90_000;
/** Automatic resumes without progress before a scan gives up (a mail that kills the process). */
export const MAX_RESUME_ATTEMPTS = 3;

export type ScanStatus = "running" | "done" | "cancelled" | "interrupted" | "failed";

export interface ScanView {
  status: ScanStatus;
  since: string | null;
  before: string | null;
  total: number;
  scanned: number;
  skipped: number;
  matched: number;
  candidates: number;
  excluded: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

const active = new Map<string, AbortController>();

type ScanRow = NonNullable<Awaited<ReturnType<typeof prisma.mailIntakeScan.findUnique>>>;

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/** Whether some process holds the scan: this one, or another whose heartbeat is fresh. */
function isHeld(row: ScanRow, now = Date.now()): boolean {
  if (active.has(row.sourceId)) return true;
  return !!row.heartbeatAt && now - row.heartbeatAt.getTime() < SCAN_LEASE_MS;
}

function statusOf(row: ScanRow): ScanStatus {
  // A row that says running but that no process holds died with a restart; the next
  // recovery pass resumes it.
  if (row.status === "running" && !isHeld(row)) return "interrupted";
  return row.status as ScanStatus;
}

export function scanViewOf(row: ScanRow): ScanView {
  return {
    status: statusOf(row),
    since: iso(row.since),
    before: iso(row.before),
    total: row.total,
    scanned: row.scanned,
    skipped: row.skipped,
    matched: row.matched,
    candidates: row.candidates,
    excluded: row.excluded,
    error: row.error,
    startedAt: row.startedAt.toISOString(),
    finishedAt: iso(row.finishedAt),
  };
}

async function personalSource(userId: string) {
  const source = await prisma.mailIntakeSource.findUnique({ where: { userId } });
  if (!source) throw new AppError("No mailbox is set up", 404, "MAIL_SOURCE_NOT_FOUND");
  if (await isServiceOff(source)) {
    throw new AppError("Mail intake is switched off for this account", 409, "MAIL_INTAKE_OFF");
  }
  return source;
}

export async function getScan(userId: string): Promise<ScanView | null> {
  const row = await prisma.mailIntakeScan.findFirst({ where: { userId } });
  return row ? scanViewOf(row) : null;
}

export interface ScanRequest {
  since?: Date | null;
  before?: Date | null;
  /** Continue an interrupted or cancelled scan from its cursor instead of starting over. */
  resume?: boolean;
}

/** Starts (or resumes) the scan as a job. One scan per source at a time. */
export async function startScan(
  userId: string,
  request: ScanRequest,
  fetcher: MailFetcher = imapFetcher,
  pauseMs = SCAN_PAUSE_MS
): Promise<JobView> {
  const source = await personalSource(userId);
  const previous = await prisma.mailIntakeScan.findUnique({ where: { sourceId: source.id } });
  if (active.has(source.id) || (previous?.status === "running" && isHeld(previous))) {
    throw new AppError("A mailbox scan is already running", 409, "MAIL_SCAN_RUNNING");
  }
  const resume = !!request.resume && !!previous && statusOf(previous) !== "done";
  const fresh = {
    status: "running",
    since: request.since ?? null,
    before: request.before ?? null,
    uidValidity: null,
    snapshotUid: null,
    cursorUid: 0,
    total: 0,
    scanned: 0,
    skipped: 0,
    matched: 0,
    candidates: 0,
    excluded: 0,
    resumeAttempts: 0,
    error: null,
    startedAt: new Date(),
    heartbeatAt: new Date(),
    finishedAt: null,
  };
  const row = resume
    ? await prisma.mailIntakeScan.update({
        where: { id: previous!.id },
        data: {
          status: "running",
          error: null,
          finishedAt: null,
          heartbeatAt: new Date(),
          resumeAttempts: 0,
        },
      })
    : await prisma.mailIntakeScan.upsert({
        where: { sourceId: source.id },
        create: { ...fresh, sourceId: source.id, userId },
        update: fresh,
      });
  return launch(row, fetcher, pauseMs);
}

function launch(row: ScanRow, fetcher: MailFetcher, pauseMs: number): JobView {
  const controller = new AbortController();
  active.set(row.sourceId, controller);
  return startJob("mailIntake.scan", row.userId, async (report) => {
    const beat = setInterval(() => {
      void prisma.mailIntakeScan
        .updateMany({ where: { id: row.id, status: "running" }, data: { heartbeatAt: new Date() } })
        .catch((err: unknown) =>
          logger.warn({ operation: "mail_intake_scan_heartbeat_failed", err: errorForLog(err) })
        );
    }, SCAN_HEARTBEAT_MS);
    beat.unref();
    try {
      return await runScan(row.id, fetcher, controller.signal, report, pauseMs);
    } finally {
      clearInterval(beat);
      active.delete(row.sourceId);
    }
  });
}

/**
 * Resumes every scan that says running but that no process holds (its heartbeat is older than
 * the lease): after a restart, or when the process holding it died. Runs at boot and with
 * every poll. A scan that keeps dying without moving its cursor stops after a few attempts and
 * says so, instead of crashing the server in a loop. Returns how many it resumed.
 */
export async function recoverScans(
  fetcher: MailFetcher = imapFetcher,
  pauseMs = SCAN_PAUSE_MS
): Promise<number> {
  const rows = await prisma.mailIntakeScan.findMany({ where: { status: "running" } });
  let resumed = 0;
  for (const row of rows) {
    if (isHeld(row)) continue;
    if (row.resumeAttempts >= MAX_RESUME_ATTEMPTS) {
      await prisma.mailIntakeScan.update({
        where: { id: row.id },
        data: { status: "failed", error: "resume_exhausted", finishedAt: new Date() },
      });
      logger.warn({ operation: "mail_intake_scan_resume_exhausted", sourceId: row.sourceId });
      continue;
    }
    // Claim the row first: only the process whose update matched the stale heartbeat resumes.
    const claimed = await prisma.mailIntakeScan.updateMany({
      where: { id: row.id, status: "running", heartbeatAt: row.heartbeatAt },
      data: { heartbeatAt: new Date(), resumeAttempts: { increment: 1 } },
    });
    if (claimed.count === 0) continue;
    try {
      await personalSource(row.userId);
    } catch (error) {
      await prisma.mailIntakeScan.update({
        where: { id: row.id },
        data: {
          status: "failed",
          error:
            error instanceof AppError && error.code === "MAIL_INTAKE_OFF"
              ? "service_off"
              : "source_missing",
          finishedAt: new Date(),
        },
      });
      continue;
    }
    logger.info({
      operation: "mail_intake_scan_resumed",
      sourceId: row.sourceId,
      cursor: row.cursorUid,
    });
    const fresh = await prisma.mailIntakeScan.findUniqueOrThrow({ where: { id: row.id } });
    launch(fresh, fetcher, pauseMs);
    resumed += 1;
  }
  return resumed;
}

/** Stops a running scan after its current batch; an interrupted one is simply marked cancelled. */
export async function cancelScan(userId: string): Promise<void> {
  const row = await prisma.mailIntakeScan.findFirst({ where: { userId } });
  if (!row) return;
  const controller = active.get(row.sourceId);
  if (controller) {
    controller.abort();
    return;
  }
  if (row.status === "running" && !isHeld(row)) {
    await prisma.mailIntakeScan.update({
      where: { id: row.id },
      data: { status: "cancelled", finishedAt: new Date() },
    });
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function runScan(
  scanId: string,
  fetcher: MailFetcher,
  signal: AbortSignal,
  report: (done: number, total: number) => void,
  pauseMs: number
): Promise<ScanView> {
  const scan = await prisma.mailIntakeScan.findUniqueOrThrow({ where: { id: scanId } });
  const source = await prisma.mailIntakeSource.findUniqueOrThrow({ where: { id: scan.sourceId } });
  // The same rules as the live intake; the forwarding allowlist does not count here either.
  const rules = buildRules(source);
  const known = await loadKnown(scan.userId);
  const presence = await loadPresence(scan.userId);
  const userRules = await loadRuleSet(scan.userId);
  let final: Partial<ScanRow> = {};
  try {
    const connection = await guardedConnection(source);
    final = await fetcher.withFolder(connection, (session) =>
      walk(scan, session, {
        rules,
        userRules,
        neverNewsletters: source.neverNewsletters,
        known,
        presence,
        signal,
        report,
        pauseMs,
      })
    );
  } catch (error) {
    const kind = reportedKind(source, classifyImapError(error));
    logger.warn({ operation: "mail_intake_scan_failed", sourceId: source.id, kind });
    final = { status: "failed", error: kind };
  }
  const row = await prisma.mailIntakeScan.update({
    where: { id: scanId },
    data: { ...final, finishedAt: new Date() },
  });
  return scanViewOf(row);
}

interface WalkContext {
  rules: ReturnType<typeof buildRules>;
  userRules: RuleSet;
  neverNewsletters: boolean;
  known: Known;
  presence: Presence;
  signal: AbortSignal;
  report: (done: number, total: number) => void;
  pauseMs: number;
}

async function walk(
  scan: ScanRow,
  session: MailSession,
  ctx: WalkContext
): Promise<Partial<ScanRow>> {
  // A changed UIDVALIDITY makes the cursor and the snapshot meaningless: start the range over.
  const sameFolder = scan.uidValidity === null || scan.uidValidity === session.uidValidity;
  const counters = sameFolder
    ? {
        cursorUid: scan.cursorUid,
        scanned: scan.scanned,
        skipped: scan.skipped,
        matched: scan.matched,
        candidates: scan.candidates,
        excluded: scan.excluded,
      }
    : { cursorUid: 0, scanned: 0, skipped: 0, matched: 0, candidates: 0, excluded: 0 };
  const all = await session.searchUids({ since: scan.since, before: scan.before });
  // The snapshot is fixed at the first walk: mail that arrives during a long scan is the live
  // intake's, and a resumed scan never runs past where the original one would have stopped.
  const snapshotUid =
    sameFolder && scan.snapshotUid !== null ? scan.snapshotUid : (all[all.length - 1] ?? 0);
  const uids = all.filter((uid) => uid > counters.cursorUid && uid <= snapshotUid);
  const total = counters.scanned + uids.length;
  await prisma.mailIntakeScan.update({
    where: { id: scan.id },
    data: {
      ...counters,
      total,
      snapshotUid,
      uidValidity: session.uidValidity,
      heartbeatAt: new Date(),
    },
  });
  ctx.report(counters.scanned, total);

  for (let i = 0; i < uids.length; i += SCAN_BATCH) {
    if (ctx.signal.aborted) return { status: "cancelled" };
    const batch = uids.slice(i, i + SCAN_BATCH);
    const headers = await session.fetchHeaders(batch);
    for (const header of headers) {
      await judgeHeader(scan, session.uidValidity, header, ctx, counters);
    }
    counters.scanned += batch.length;
    counters.cursorUid = batch[batch.length - 1];
    // The cursor moved: the scan is alive, its automatic resumes start counting afresh.
    await prisma.mailIntakeScan.update({
      where: { id: scan.id },
      data: { ...counters, heartbeatAt: new Date(), resumeAttempts: 0 },
    });
    ctx.report(counters.scanned, total);
    if (ctx.pauseMs > 0 && i + SCAN_BATCH < uids.length) await sleep(ctx.pauseMs);
  }
  return { status: "done" };
}

type Counters = {
  skipped: number;
  matched: number;
  candidates: number;
  excluded: number;
};

/** One header: skipped, matched, excluded with its reason, or a candidate. */
async function judgeHeader(
  scan: ScanRow,
  uidValidity: string,
  header: HeaderInfo,
  ctx: WalkContext,
  counters: Counters
): Promise<void> {
  const rule = ruleVerdict(ctx.userRules, header.from, header.subject);
  const verdict = judge(header, ctx.rules);
  if (!verdict.take && rule !== "allow") {
    counters.skipped += 1;
    return;
  }
  const profile = profileOf(header.from, !!brandOf(header.from, ctx.rules));
  const classification = classifyMail({
    from: header.from,
    subject: header.subject,
    bulk: {
      listId: header.hasListId,
      listUnsubscribe: header.listUnsubscribe,
      precedence: header.precedence ?? null,
      autoSubmitted: header.autoSubmitted ?? null,
    },
    profile,
  });
  const found = matchCandidate(header, verdict, ctx.known);
  // A change or cancellation of a booking already recorded is exactly the mail worth listing:
  // its reference matching an entry must not hide it as "already there".
  const changesKnown =
    found === "reference" &&
    (classification.mailClass === "booking_change" ||
      classification.mailClass === "booking_cancellation");
  if ((found === "reference" && !changesKnown) || found === "message") {
    counters.matched += 1;
    return;
  }
  const match = found === "likely_present" ? found : null;
  const travel = hasTravelEvidence({
    subject: header.subject,
    from: header.from,
    kind: verdict.kind,
  });
  const decision =
    rule === "deny"
      ? { action: "exclude" as const, reason: "sender_denied" }
      : decideScan(classification, {
          neverNewsletters: ctx.neverNewsletters,
          travel,
          // Only a confirmation may claim a stay (`candidatePresence.ts`).
          present:
            travel &&
            classification.mailClass === "booking_confirmation" &&
            isPresent(header.subject, header.date, ctx.presence),
        });
  if (decision.action === "exclude") {
    const wrote = await recordExcludedCandidate({
      sourceId: scan.sourceId,
      userId: scan.userId,
      uidValidity,
      uid: header.uid,
      messageId: header.messageId,
      receivedAt: header.date,
      from: header.from,
      subject: header.subject,
      brand: verdict.brand,
      guessedDomain: verdict.kind,
      mailClass: classification.mailClass,
      reason: decision.reason,
    });
    if (wrote) counters.excluded += 1;
    return;
  }
  const kept = await keepCandidate(
    scan,
    uidValidity,
    header,
    verdict,
    match,
    classification.mailClass
  );
  if (kept) counters.candidates += 1;
}

/** Stores a candidate unless this mail (same UID, or same Message-ID) is listed or ignored already. */
async function keepCandidate(
  scan: ScanRow,
  uidValidity: string,
  header: HeaderInfo,
  verdict: Verdict,
  match: "likely_present" | null,
  mailClass: string
): Promise<boolean> {
  const existing = await prisma.mailIntakeCandidate.findFirst({
    where: {
      sourceId: scan.sourceId,
      OR: [
        { uidValidity, uid: header.uid },
        ...(header.messageId ? [{ messageId: header.messageId }] : []),
      ],
    },
    select: { id: true },
  });
  if (existing) return false;
  await prisma.mailIntakeCandidate.create({
    data: {
      sourceId: scan.sourceId,
      userId: scan.userId,
      uidValidity,
      uid: header.uid,
      messageId: header.messageId,
      receivedAt: header.date,
      fromAddress: header.from,
      subject: header.subject?.slice(0, 500) ?? null,
      brand: verdict.brand,
      guessedDomain: verdict.kind,
      matchHint: match,
      mailClass,
      classifierVersion: CLASSIFIER_VERSION,
    },
  });
  return true;
}

/** Test seam: forget the in-memory handles (what a restart does). */
export function forgetActiveScans(): void {
  active.clear();
}
