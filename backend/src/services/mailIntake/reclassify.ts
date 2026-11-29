/**
 * Re-judges the stored mail proposals with the current classifier, once per classifier
 * version (the rows carry the version that judged them). Runs after boot.
 *
 * - An open scan candidate (header fields only) whose headers now show a non-booking class
 *   moves to the excluded list.
 * - A pending inbox proposal (a kept mail the parser found something in) moves to the
 *   excluded list only when the classifier calls it a non-booking class — a review request,
 *   a Meldeschein, an advert. Missing evidence alone never moves a proposal: the parser
 *   already found an entry in it.
 *
 * Nothing is deleted. Each moved row remembers where it came from (`excludedFrom`, or the
 * candidate's own status), and "doch importieren" puts it back.
 */
import { prisma } from "../../db";
import logger from "../../utils/logger";
import { readHeaders } from "./mailHeaders";
import { readKept } from "./keptOriginal";
import { buildRules, brandOf } from "./prefilter";
import { CLASSIFIER_VERSION, classifyMail } from "./classify/classifier";
import { NON_BOOKING_CLASSES, type MailClass } from "./classify/cues";
import { judgeMail } from "./classify/judge";
import { profileOf } from "./classify/senderProfiles";

const BATCH = 200;

export interface ReclassifyResult {
  candidatesJudged: number;
  candidatesExcluded: number;
  proposalsJudged: number;
  proposalsExcluded: number;
}

/** Whether a class keeps a mail out of the proposals given the source's newsletter switch. */
function excludes(mailClass: MailClass, neverNewsletters: boolean): boolean {
  if (mailClass === "marketing") return neverNewsletters;
  return NON_BOOKING_CLASSES.includes(mailClass);
}

async function reclassifyCandidates(result: ReclassifyResult): Promise<void> {
  for (;;) {
    const rows = await prisma.mailIntakeCandidate.findMany({
      where: { status: "open", classifierVersion: { lt: CLASSIFIER_VERSION } },
      include: { source: true },
      take: BATCH,
    });
    if (rows.length === 0) return;
    for (const row of rows) {
      const rules = buildRules(row.source);
      const profile = profileOf(row.fromAddress, !!brandOf(row.fromAddress, rules));
      // The scan kept no mass-mail headers for old rows; the subject and sender decide.
      const c = classifyMail({ from: row.fromAddress, subject: row.subject, bulk: {}, profile });
      const out = excludes(c.mailClass, row.source.neverNewsletters);
      await prisma.mailIntakeCandidate.update({
        where: { id: row.id },
        data: {
          mailClass: c.mailClass,
          classifierVersion: CLASSIFIER_VERSION,
          ...(out ? { status: "excluded", classReason: c.reason } : {}),
        },
      });
      result.candidatesJudged += 1;
      if (out) result.candidatesExcluded += 1;
    }
  }
}

async function reclassifyProposals(result: ReclassifyResult): Promise<void> {
  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.mailIntakeMessage.findMany({
      where: {
        status: "proposed",
        dismissedAt: null,
        userId: { not: null },
        documentId: { not: null },
        classifierVersion: { lt: CLASSIFIER_VERSION },
      },
      include: { source: true },
      orderBy: { id: "asc" },
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (rows.length === 0) return;
    for (const row of rows) {
      cursor = row.id;
      try {
        const raw = await readKept(row.userId!, row.documentId!);
        const headers = readHeaders(raw, row.source.authservId);
        const judged = await judgeMail(row.source, row.userId!, headers, raw);
        const c = judged.classification;
        const out = excludes(c.mailClass, row.source.neverNewsletters);
        await prisma.mailIntakeMessage.update({
          where: { id: row.id },
          data: {
            mailClass: c.mailClass,
            classifierVersion: CLASSIFIER_VERSION,
            ...(out ? { status: "excluded", excludedFrom: "proposed", classReason: c.reason } : {}),
          },
        });
        result.proposalsJudged += 1;
        if (out) result.proposalsExcluded += 1;
      } catch (error) {
        // An unreadable original stays a proposal; it is marked judged so it is not retried forever.
        logger.warn({ operation: "mail_intake_reclassify_failed", messageId: row.id, err: error });
        await prisma.mailIntakeMessage.update({
          where: { id: row.id },
          data: { classifierVersion: CLASSIFIER_VERSION },
        });
      }
    }
  }
}

export async function reclassifyPending(): Promise<ReclassifyResult> {
  const result: ReclassifyResult = {
    candidatesJudged: 0,
    candidatesExcluded: 0,
    proposalsJudged: 0,
    proposalsExcluded: 0,
  };
  await reclassifyCandidates(result);
  await reclassifyProposals(result);
  if (result.candidatesJudged + result.proposalsJudged > 0) {
    logger.info({ operation: "mail_intake_reclassified", context: result });
  }
  return result;
}
