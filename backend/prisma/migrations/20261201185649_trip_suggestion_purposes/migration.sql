-- Per-purpose trip suggestion switches (spec 2026-12-01-trip-suggestions-by-purpose).
-- NULL reads as both purposes off, which is what a NEW account starts with. Every
-- EXISTING account is written explicitly from its master switch, so the upgrade
-- neither adds nor removes a single card: master on -> both purposes on, no evidence
-- required; master off -> both off (the master still gates everything anyway).

-- AlterTable
ALTER TABLE "user_settings" ADD COLUMN     "trip_suggestion_purposes" JSONB;

-- An existing account without a settings row read the column defaults (master on).
-- It gets a row now, or it would read the new NULL as "both off" and lose its cards.
INSERT INTO "user_settings" ("id", "user_id", "data", "updated_at")
SELECT gen_random_uuid()::text, u."id", '{}'::jsonb, now()
FROM "users" u
WHERE NOT EXISTS (SELECT 1 FROM "user_settings" s WHERE s."user_id" = u."id");

UPDATE "user_settings"
SET "trip_suggestion_purposes" = jsonb_build_object(
  'business', jsonb_build_object('enabled', "trip_suggestions_enabled", 'requireEvidence', false),
  'private', jsonb_build_object('enabled', "trip_suggestions_enabled")
);
