-- AlterTable
ALTER TABLE "trips" ADD COLUMN     "share_business_visits" TEXT;

-- CreateTable
CREATE TABLE "share_business_holds" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "trip_id" TEXT NOT NULL,
    "place_visit_id" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "kind" TEXT NOT NULL DEFAULT 'create',
    "before" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "share_business_holds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "share_business_holds_place_visit_id_key" ON "share_business_holds"("place_visit_id");

-- CreateIndex
CREATE INDEX "share_business_holds_user_id_state_idx" ON "share_business_holds"("user_id", "state");

-- CreateIndex
CREATE INDEX "share_business_holds_group_id_idx" ON "share_business_holds"("group_id");

-- CreateIndex
CREATE INDEX "share_business_holds_trip_id_idx" ON "share_business_holds"("trip_id");

-- AddForeignKey
ALTER TABLE "share_business_holds" ADD CONSTRAINT "share_business_holds_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_business_holds" ADD CONSTRAINT "share_business_holds_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "trip_share_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_business_holds" ADD CONSTRAINT "share_business_holds_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_business_holds" ADD CONSTRAINT "share_business_holds_place_visit_id_fkey" FOREIGN KEY ("place_visit_id") REFERENCES "place_visits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed vocabularies (services/sharing/business/*).
ALTER TABLE "trips" ADD CONSTRAINT "trips_share_business_visits_check"
  CHECK ("share_business_visits" IS NULL OR "share_business_visits" IN ('share', 'never', 'ask'));
ALTER TABLE "share_business_holds" ADD CONSTRAINT "share_business_holds_state_check"
  CHECK ("state" IN ('pending', 'private'));
ALTER TABLE "share_business_holds" ADD CONSTRAINT "share_business_holds_kind_check"
  CHECK ("kind" IN ('create', 'update'));
