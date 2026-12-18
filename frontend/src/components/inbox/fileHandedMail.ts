import { clearFilingDocument } from "../../lib/api/filingDocument";
import { mailIntakeApi } from "../../lib/api/mailIntake";
import { logger } from "../../lib/logger";
import type { MailIntakeHandoff } from "./mailIntakeHandoff";

/**
 * After the entry made from a handed-over mail was saved: stop the id-carrying filing and let
 * the server close the card. The .eml was filed by its exact id in the create request when the
 * save path could carry it; otherwise the server falls back to the entry created since the
 * dialog opened. An answer of "no entry", or a failed call, is reported — never taken for
 * success (a 200 with `entry: null` once went unnoticed and the mail stayed unattached).
 */
export async function fileHandedMail(
  handoff: MailIntakeHandoff,
  reportNotFiled: () => void
): Promise<void> {
  clearFilingDocument();
  try {
    const { entry } = await mailIntakeApi.fileOriginal(handoff.messageId, handoff.openedAt);
    if (!entry) reportNotFiled();
  } catch (error) {
    logger.error("Failed to file the original mail with the new entry", error);
    reportNotFiled();
  }
}
