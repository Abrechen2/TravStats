-- A note without a place and without a zone has no zone (ADR 0002 D2: abstain,
-- never a placeholder UTC). Additive: widen the column, then clear the
-- placeholder the previous release wrote for precision "unknown".
ALTER TABLE "notes" ALTER COLUMN "occurred_zone" DROP NOT NULL;
UPDATE "notes" SET "occurred_zone" = NULL WHERE "occurred_precision" = 'unknown';
