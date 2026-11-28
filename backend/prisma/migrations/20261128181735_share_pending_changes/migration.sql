-- AlterTable
ALTER TABLE "user_settings" ADD COLUMN     "share_changes_mode" TEXT;

-- CreateTable
CREATE TABLE "share_pending_items" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "trip_id" TEXT NOT NULL,
    "sender_key" TEXT NOT NULL,
    "author" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "handled_at" TIMESTAMP(3),
    "applied" INTEGER NOT NULL DEFAULT 0,
    "rejected" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "share_pending_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "share_pending_changes" (
    "id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_key" TEXT NOT NULL,
    "after" JSONB NOT NULL,
    "sender_before" JSONB,
    "held" JSONB,
    "conflicts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "label" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "share_pending_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "share_pending_items_user_id_handled_at_idx" ON "share_pending_items"("user_id", "handled_at");

-- CreateIndex
CREATE INDEX "share_pending_items_group_id_idx" ON "share_pending_items"("group_id");

-- CreateIndex
CREATE UNIQUE INDEX "share_pending_items_open_key" ON "share_pending_items"("user_id", "group_id", "sender_key") WHERE (handled_at IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "share_pending_changes_item_id_entity_type_entity_key_key" ON "share_pending_changes"("item_id", "entity_type", "entity_key");

-- AddForeignKey
ALTER TABLE "share_pending_items" ADD CONSTRAINT "share_pending_items_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_pending_items" ADD CONSTRAINT "share_pending_items_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "trip_share_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_pending_changes" ADD CONSTRAINT "share_pending_changes_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "share_pending_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Before rc.52 every change from another member was applied at once and announced by one notice
-- per entry. Those changes are in the data already, so they cannot become pending; their unread
-- notices stay as read history and the inbox badge counts the new grouped items instead. A
-- deleted-entry notice keeps its action (`undone_at` stays null); an open conflict stays unread.
UPDATE "share_notices"
SET "read_at" = CURRENT_TIMESTAMP
WHERE "read_at" IS NULL
  AND "kind" IN ('created', 'updated', 'deleted')
  AND "entity_type" IS NOT NULL
  AND "entity_type" <> 'trip';
