-- Travel-local day (ADR 0004), phase P1: the facts it needs, nothing derived.
--
-- Additive except for the CountryDay key, which gains `day_rule` and so only
-- gets wider: every existing row keeps its meaning (`utc`) and stays unique.
-- No day row is written; every old date keeps its cut through the seeded
-- home span and the account's cutover (`shared/time/travelDay.ts`).

-- DropIndex
DROP INDEX "country_days_user_id_date_country_code_source_key";

-- AlterTable
ALTER TABLE "country_days" ADD COLUMN     "day_rule" TEXT NOT NULL DEFAULT 'utc';

-- AlterTable
ALTER TABLE "travtrack_day_sources" ADD COLUMN     "rule_version" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "windows" JSONB,
ADD COLUMN     "zone_changes" JSONB;

-- AlterTable
ALTER TABLE "travtrack_points" ADD COLUMN     "zone" TEXT;

-- CreateTable
CREATE TABLE "home_zone_spans" (
    "user_id" TEXT NOT NULL,
    "from_at" TIMESTAMP(3) NOT NULL,
    "zone" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "home_zone_spans_pkey" PRIMARY KEY ("user_id","from_at")
);

-- CreateTable
CREATE TABLE "day_rule_spans" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "from_at" TIMESTAMP(3) NOT NULL,
    "until_at" TIMESTAMP(3),
    "trip_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "day_rule_spans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "day_rule_spans_user_id_from_at_idx" ON "day_rule_spans"("user_id", "from_at");

-- CreateIndex
CREATE UNIQUE INDEX "day_rule_spans_one_cutover_key" ON "day_rule_spans"("user_id") WHERE (kind = 'cutover');

-- CreateIndex
CREATE UNIQUE INDEX "country_days_user_id_date_country_code_source_day_rule_key" ON "country_days"("user_id", "date", "country_code", "source", "day_rule");

-- AddForeignKey
ALTER TABLE "home_zone_spans" ADD CONSTRAINT "home_zone_spans_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "day_rule_spans" ADD CONSTRAINT "day_rule_spans_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Constraints Prisma cannot see.
ALTER TABLE "country_days" ADD CONSTRAINT "country_days_day_rule_check" CHECK ("day_rule" IN ('utc', 'local'));

ALTER TABLE "day_rule_spans" ADD CONSTRAINT "day_rule_spans_kind_check" CHECK (
  ("kind" = 'cutover' AND "until_at" IS NULL AND "trip_id" IS NULL)
  OR ("kind" = 'recut' AND "until_at" IS NOT NULL AND "until_at" > "from_at")
);

-- Data: every account gets one home span "since ever" (the epoch stands for it) in the zone
-- its profile names today (UTC when it names none or one Postgres does not know)...
INSERT INTO "home_zone_spans" ("user_id", "from_at", "zone")
SELECT u."id", TIMESTAMP '1970-01-01 00:00:00', COALESCE(
  (SELECT n."name" FROM "pg_timezone_names" n
    WHERE n."name" = (SELECT s."data" -> 'display' ->> 'timezone' FROM "user_settings" s WHERE s."user_id" = u."id")
    LIMIT 1),
  'UTC')
FROM "users" u
ON CONFLICT DO NOTHING;

-- ...and one cutover at the end of the profile-local day this runs in: before it every
-- projection keeps its pre-0004 cut, from it the travel-local day applies.
INSERT INTO "day_rule_spans" ("id", "user_id", "kind", "from_at")
SELECT gen_random_uuid()::text, h."user_id", 'cutover',
  (((date_trunc('day', now() AT TIME ZONE h."zone") + INTERVAL '1 day') AT TIME ZONE h."zone") AT TIME ZONE 'UTC')
FROM "home_zone_spans" h
WHERE h."from_at" = TIMESTAMP '1970-01-01 00:00:00'
ON CONFLICT ("user_id") WHERE "kind" = 'cutover' DO NOTHING;
