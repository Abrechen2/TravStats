-- AlterTable
ALTER TABLE "mail_intake_sources" ADD COLUMN     "retention_days" INTEGER NOT NULL DEFAULT 365;

-- AlterTable
ALTER TABLE "user_settings" ADD COLUMN     "plugin_call_retention_days" INTEGER NOT NULL DEFAULT 90;
