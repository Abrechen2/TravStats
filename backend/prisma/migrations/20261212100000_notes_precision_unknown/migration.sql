-- A note written without a position and without a zone is filed with precision
-- "unknown" (rc.10 zone completeness). The CHECK is hand-written in
-- 20261010175834_standalone_notes, invisible to Prisma, so it is widened by hand.
ALTER TABLE "notes" DROP CONSTRAINT "notes_occurred_precision_check";
ALTER TABLE "notes" ADD CONSTRAINT "notes_occurred_precision_check"
  CHECK ("occurred_precision" IN ('minute', 'day', 'unknown'));
