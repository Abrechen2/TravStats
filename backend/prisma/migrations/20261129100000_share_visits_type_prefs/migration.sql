-- Trip sharing 2026-11-29: place visits become a shareable type (share_key), and each account can
-- switch places and documents off per sharing person (no row = both on).

-- AlterTable
ALTER TABLE "place_visits" ADD COLUMN     "share_key" TEXT;

-- CreateTable
CREATE TABLE "share_type_prefs" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "person_user_id" TEXT,
    "remote_account_id" TEXT,
    "places" BOOLEAN NOT NULL DEFAULT true,
    "documents" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "share_type_prefs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "share_type_prefs_person_user_id_idx" ON "share_type_prefs"("person_user_id");

-- CreateIndex
CREATE INDEX "share_type_prefs_remote_account_id_idx" ON "share_type_prefs"("remote_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "share_type_prefs_user_id_person_user_id_key" ON "share_type_prefs"("user_id", "person_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "share_type_prefs_user_id_remote_account_id_key" ON "share_type_prefs"("user_id", "remote_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "place_visits_user_id_share_key_key" ON "place_visits"("user_id", "share_key");

-- AddForeignKey
ALTER TABLE "share_type_prefs" ADD CONSTRAINT "share_type_prefs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_type_prefs" ADD CONSTRAINT "share_type_prefs_person_user_id_fkey" FOREIGN KEY ("person_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_type_prefs" ADD CONSTRAINT "share_type_prefs_remote_account_id_fkey" FOREIGN KEY ("remote_account_id") REFERENCES "remote_share_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Exactly one person: a local account or a person on another server.
ALTER TABLE "share_type_prefs" ADD CONSTRAINT "share_type_prefs_single_person_check"
  CHECK (("person_user_id" IS NULL) <> ("remote_account_id" IS NULL));

-- A notice may name a place visit. Mirrors schemas/sharing.ts; shareVocabulary.test.ts holds the
-- two together.
ALTER TABLE share_notices DROP CONSTRAINT share_notices_entity_type_check;
ALTER TABLE share_notices ADD CONSTRAINT share_notices_entity_type_check
  CHECK (entity_type IS NULL OR entity_type IN
    ('trip', 'flight', 'lodgingStay', 'cruise', 'rail', 'bus', 'ferry', 'rental', 'placeVisit', 'roadtrip', 'tour', 'stop'));
