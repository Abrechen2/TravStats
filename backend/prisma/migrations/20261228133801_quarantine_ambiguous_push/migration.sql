-- AlterTable
ALTER TABLE "device_push" ADD COLUMN     "needs_registration" BOOLEAN NOT NULL DEFAULT false;

-- No current owner can be inferred for an address used by several pairings.
-- Persist this decision across logout, revocation and account deletion.
-- A new registration clears the flag. Keep the individual mute lists intact.
WITH endpoints AS (
    SELECT "api_token_id", count(*) OVER (
        PARTITION BY "platform", "token",
            CASE WHEN "platform" = 'ios'
                 THEN COALESCE("apns_environment", 'production') END
    ) AS owners
    FROM "device_push"
)
UPDATE "device_push" AS d
SET "needs_registration" = true
FROM endpoints AS e
WHERE d."api_token_id" = e."api_token_id" AND e.owners > 1;
