-- AlterTable
ALTER TABLE "calendar_rules" ADD COLUMN     "purpose_key" TEXT;

-- AlterTable
ALTER TABLE "suggestion_plugins" ADD COLUMN     "purpose" TEXT,
ADD COLUMN     "purpose_key" TEXT;
