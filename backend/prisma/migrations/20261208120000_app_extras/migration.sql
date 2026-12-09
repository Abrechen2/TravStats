-- The Companion's scout ignore lists and per-device switches, stored beside (not inside)
-- app_prefs: an older app replaces app_prefs whole and would wipe them. Additive, nullable.
ALTER TABLE "user_settings" ADD COLUMN IF NOT EXISTS "app_extras" JSONB;
