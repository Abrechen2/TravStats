-- AlterTable
ALTER TABLE "mail_intake_candidates" ADD COLUMN     "class_reason" TEXT,
ADD COLUMN     "classifier_version" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "mail_class" TEXT;

-- AlterTable
ALTER TABLE "mail_intake_messages" ADD COLUMN     "class_reason" TEXT,
ADD COLUMN     "classifier_version" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "excluded_from" TEXT,
ADD COLUMN     "mail_class" TEXT;

-- AlterTable
ALTER TABLE "mail_intake_scans" ADD COLUMN     "excluded" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "heartbeat_at" TIMESTAMP(3),
ADD COLUMN     "resume_attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "snapshot_uid" INTEGER;

-- AlterTable
ALTER TABLE "mail_intake_sources" ADD COLUMN     "never_newsletters" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "mail_intake_rules" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "effect" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "subject_stem" TEXT NOT NULL DEFAULT '',
    "origin" TEXT NOT NULL DEFAULT 'user',
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mail_intake_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mail_intake_rules_user_id_idx" ON "mail_intake_rules"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "mail_intake_rules_user_id_effect_scope_value_subject_stem_key" ON "mail_intake_rules"("user_id", "effect", "scope", "value", "subject_stem");

-- AddForeignKey
ALTER TABLE "mail_intake_rules" ADD CONSTRAINT "mail_intake_rules_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
