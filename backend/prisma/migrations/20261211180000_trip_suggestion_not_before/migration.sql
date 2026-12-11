-- Trip suggestions: no proposal about days before this one. Additive, nullable: every
-- existing account keeps "no cut-off".
ALTER TABLE "user_settings" ADD COLUMN IF NOT EXISTS "trip_suggestion_not_before" DATE;
