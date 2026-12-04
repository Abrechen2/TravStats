/**
 * Bounded retention for two audit tables that grew without end (privacy hygiene, 2026-12-04):
 *
 * - `mail_intake_messages`: a per-mail row of a source older than the source's `retentionDays`
 *   (default 365, 0 = keep) is deleted once nothing is open on it — the proposal was dismissed,
 *   its import result resolved, or the mail never became a proposal (duplicate, nothing,
 *   rejected, failed). An open proposal and an open import result stay, however old. Its import
 *   result goes with it (cascade); the stored mail stays a Document.
 * - `suggestion_plugin_calls`: a call older than the account's `pluginCallRetentionDays`
 *   (default 90, 0 = keep) is deleted. The hourly/daily limits count only the last 24 h
 *   (`plugins/ask.ts`), so a pruned row never lifts them. An answer that a still-pending stay
 *   suggestion relies on (it tells the catch-up the plugin already answered) is kept.
 * - `mail_import_results` rows that name neither a mail nor a candidate any more (left behind by
 *   mail source removed before 2026-12-04, when its removal began taking them along) are swept.
 *
 * Every delete is bounded per statement so a first run on a big table never holds a long lock.
 */
import { prisma } from "../../db";

export const MAIL_RETENTION_DEFAULT_DAYS = 365;
export const PLUGIN_CALL_RETENTION_DEFAULT_DAYS = 90;
/** Rows deleted per statement; the loop repeats until a batch comes back short. */
const BATCH = 5000;
/** Upper bound of batches per table per run; the rest waits for the next night. */
const MAX_BATCHES = 200;

export interface RetentionResult {
  mailMessages: number;
  pluginCalls: number;
  orphanResults: number;
}

async function repeatBounded(step: () => Promise<number>): Promise<number> {
  let total = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const n = await step();
    total += n;
    if (n < BATCH) break;
  }
  return total;
}

/** Settled per-mail rows past their source's retention. */
export async function pruneMailMessages(now: Date = new Date()): Promise<number> {
  return repeatBounded(
    () => prisma.$executeRaw`
      DELETE FROM mail_intake_messages
       WHERE id IN (
         SELECT m.id
           FROM mail_intake_messages m
           JOIN mail_intake_sources s ON s.id = m.source_id
           LEFT JOIN mail_import_results r ON r.message_id = m.id
          WHERE s.retention_days > 0
            AND m.created_at < ${now}::timestamptz - make_interval(days => s.retention_days)
            -- An open import result is never pruned, not even under a dismissed proposal.
            AND (r.id IS NULL OR r.resolution IS NOT NULL)
            AND (m.dismissed_at IS NOT NULL OR r.id IS NOT NULL OR m.status <> 'proposed')
          LIMIT ${BATCH}
       )`
  );
}

/** Plugin calls past the account's retention, except answers a pending stay still needs. */
export async function prunePluginCalls(now: Date = new Date()): Promise<number> {
  return repeatBounded(
    () => prisma.$executeRaw`
      DELETE FROM suggestion_plugin_calls
       WHERE id IN (
         SELECT c.id
           FROM suggestion_plugin_calls c
           LEFT JOIN user_settings us ON us.user_id = c.user_id
          WHERE COALESCE(us.plugin_call_retention_days, ${PLUGIN_CALL_RETENTION_DEFAULT_DAYS}) > 0
            AND c.at < ${now}::timestamptz - make_interval(
                  days => COALESCE(us.plugin_call_retention_days, ${PLUGIN_CALL_RETENTION_DEFAULT_DAYS}))
            AND NOT (
              c.outcome IN ('ok', 'empty') AND c.invalidated_at IS NULL
              AND EXISTS (
                SELECT 1 FROM dawarich_stays s
                 WHERE s.user_id = c.user_id AND s.status = 'pending'
                   AND c.stop_start_at <= s.source_end_at AND c.stop_end_at >= s.source_start_at
              )
            )
          LIMIT ${BATCH}
       )`
  );
}

/** Import results that point at nothing: their mail and their candidate are both gone. */
export async function pruneOrphanImportResults(): Promise<number> {
  return repeatBounded(
    () => prisma.$executeRaw`
      DELETE FROM mail_import_results
       WHERE id IN (
         SELECT id FROM mail_import_results
          WHERE message_id IS NULL AND candidate_id IS NULL
          LIMIT ${BATCH}
       )`
  );
}

export async function runPrivacyRetention(now: Date = new Date()): Promise<RetentionResult> {
  const mailMessages = await pruneMailMessages(now);
  const pluginCalls = await prunePluginCalls(now);
  const orphanResults = await pruneOrphanImportResults();
  return { mailMessages, pluginCalls, orphanResults };
}
