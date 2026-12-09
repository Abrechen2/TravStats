-- What a visit's stop was, as the owner confirmed it (`charging`). Additive, nullable: every
-- existing visit stays "not said".
ALTER TABLE "place_visits" ADD COLUMN IF NOT EXISTS "stop_kind" TEXT;
