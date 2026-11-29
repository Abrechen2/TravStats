-- AlterTable
ALTER TABLE "travtrack_fixed_places" ADD COLUMN     "address" TEXT,
ADD COLUMN     "category" TEXT,
ADD COLUMN     "category_label" TEXT,
ADD COLUMN     "external_ref" TEXT,
ADD COLUMN     "valid_from" DATE,
ADD COLUMN     "valid_until" DATE,
ADD COLUMN     "zone" TEXT;

-- CreateTable
CREATE TABLE "time_at_place_sessions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "from_at" TIMESTAMP(3) NOT NULL,
    "until_at" TIMESTAMP(3) NOT NULL,
    "pieces" JSONB NOT NULL,
    "measured_ms" INTEGER NOT NULL,
    "coverage" DOUBLE PRECISION NOT NULL,
    "zone" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lon" DOUBLE PRECISION NOT NULL,
    "tier" TEXT NOT NULL,
    "conflict" BOOLEAN NOT NULL DEFAULT false,
    "category" TEXT,
    "label" TEXT,
    "fixed_place_id" TEXT,
    "place_id" TEXT,
    "visit_id" TEXT,
    "stay_id" TEXT,
    "customer" TEXT,
    "purpose" TEXT,
    "purpose_key" TEXT,
    "purpose_source" TEXT,
    "trip_id" TEXT,
    "fix_count" INTEGER NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "provenance" JSONB NOT NULL,
    "rule_version" INTEGER NOT NULL,
    "built_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "time_at_place_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "time_at_place_days" (
    "user_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "covered_ms" INTEGER NOT NULL,
    "totals" JSONB NOT NULL,
    "session_ids" JSONB NOT NULL,
    "rule_version" INTEGER NOT NULL,
    "built_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "time_at_place_days_pkey" PRIMARY KEY ("user_id","day")
);

-- CreateTable
CREATE TABLE "time_at_place_state" (
    "user_id" TEXT NOT NULL,
    "rule_version" INTEGER NOT NULL DEFAULT 0,
    "fingerprint" TEXT NOT NULL DEFAULT '',
    "last_run_at" TIMESTAMP(3),
    "last_error_kind" TEXT,

    CONSTRAINT "time_at_place_state_pkey" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE INDEX "time_at_place_sessions_user_id_from_at_idx" ON "time_at_place_sessions"("user_id", "from_at");

-- CreateIndex
CREATE INDEX "time_at_place_sessions_user_id_until_at_idx" ON "time_at_place_sessions"("user_id", "until_at");

-- AddForeignKey
ALTER TABLE "time_at_place_sessions" ADD CONSTRAINT "time_at_place_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "time_at_place_days" ADD CONSTRAINT "time_at_place_days_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "time_at_place_state" ADD CONSTRAINT "time_at_place_state_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The category vocabulary (spec 2026-11-29-time-at-places).
ALTER TABLE "travtrack_fixed_places" ADD CONSTRAINT "travtrack_fixed_places_category_check"
  CHECK ("category" IS NULL OR "category" IN ('office', 'customer', 'other'));
