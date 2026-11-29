/**
 * A header-only row in the excluded list: what a private folder leaves behind when the
 * classifier keeps a booking sender's mail out of the proposals. No body, no document.
 */
import { prisma } from "../../db";
import { CLASSIFIER_VERSION } from "./classify/classifier";
import type { MailClass } from "./classify/cues";

export interface ExcludedCandidateInput {
  sourceId: string;
  userId: string;
  uidValidity: string;
  uid: number;
  messageId: string | null;
  receivedAt: Date | null;
  from: string | null;
  subject: string | null;
  brand?: string | null;
  guessedDomain?: string | null;
  mailClass: MailClass;
  reason: string | null;
}

/**
 * Writes a header-only excluded row unless this mail (same UID or Message-ID) is listed
 * already — an open or ignored row keeps the user's decision. Returns whether it wrote one.
 */
export async function recordExcludedCandidate(input: ExcludedCandidateInput): Promise<boolean> {
  const existing = await prisma.mailIntakeCandidate.findFirst({
    where: {
      sourceId: input.sourceId,
      OR: [
        { uidValidity: input.uidValidity, uid: input.uid },
        ...(input.messageId ? [{ messageId: input.messageId }] : []),
      ],
    },
    select: { id: true },
  });
  if (existing) return false;
  await prisma.mailIntakeCandidate.create({
    data: {
      sourceId: input.sourceId,
      userId: input.userId,
      uidValidity: input.uidValidity,
      uid: input.uid,
      messageId: input.messageId,
      receivedAt: input.receivedAt,
      fromAddress: input.from,
      subject: input.subject?.slice(0, 500) ?? null,
      brand: input.brand ?? null,
      guessedDomain: input.guessedDomain ?? null,
      status: "excluded",
      mailClass: input.mailClass,
      classReason: input.reason,
      classifierVersion: CLASSIFIER_VERSION,
    },
  });
  return true;
}
