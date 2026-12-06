-- Travel-local day for the WHOLE history (ADR 0004, owner decision 2026-12-06): the account's
-- cutover moves to the start of history, so no date keeps the pre-0004 UTC / home-zone cut, and
-- the per-trip re-cut spans become redundant.
--
-- Nothing derived is rewritten here. One `pending` row per account records that its projections
-- owe a re-cut; `services/travtrack/travelDay/wholeHistory.ts` marks the days dirty in the heavy
-- slot, lets the ordinary projections re-derive them, and records how many dates moved.

-- CreateTable
CREATE TABLE "travel_day_recuts" (
    "user_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "before" JSONB,
    "days_changed" INTEGER,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "travel_day_recuts_pkey" PRIMARY KEY ("user_id")
);

-- AddForeignKey
ALTER TABLE "travel_day_recuts" ADD CONSTRAINT "travel_day_recuts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Constraints Prisma cannot see.
ALTER TABLE "travel_day_recuts" ADD CONSTRAINT "travel_day_recuts_status_check" CHECK ("status" IN ('pending', 'marked', 'done'));

-- Data: an account whose cutover lies after the start of history owes a re-cut (one whose cutover
-- already sits at the epoch has none to make, which keeps a replay of this file harmless)...
INSERT INTO "travel_day_recuts" ("user_id")
SELECT DISTINCT d."user_id" FROM "day_rule_spans" d
WHERE d."kind" = 'cutover' AND d."from_at" > TIMESTAMP '1970-01-01 00:00:00'
ON CONFLICT DO NOTHING;

-- ...its cutover moves to the epoch the home span already uses...
UPDATE "day_rule_spans" SET "from_at" = TIMESTAMP '1970-01-01 00:00:00'
WHERE "kind" = 'cutover' AND "from_at" > TIMESTAMP '1970-01-01 00:00:00';

-- ...and a per-trip re-cut is redundant now that every trip is cut travel-local.
DELETE FROM "day_rule_spans" WHERE "kind" = 'recut';
