-- Trip sharing 2026-11-29, part two: documents travel in linked trips. A link of a document to a
-- shared entry (or to the shared trip) carries the share key; the receiver stores the bytes as its
-- own document after confirming (docs/superpowers/specs/2026-11-29-share-documents.md).

-- AlterTable
ALTER TABLE "document_links" ADD COLUMN     "share_key" TEXT,
ADD COLUMN     "user_id" TEXT;

-- The link's account is its document's: backfilled, then kept by a trigger on insert, so the
-- writers that create links need not name it (a document never changes owner).
UPDATE "document_links" l SET "user_id" = d."user_id" FROM "documents" d WHERE d."id" = l."document_id";

CREATE OR REPLACE FUNCTION document_links_set_user_id() RETURNS trigger AS $$
BEGIN
  SELECT d."user_id" INTO NEW."user_id" FROM "documents" d WHERE d."id" = NEW."document_id";
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "document_links_user_id" BEFORE INSERT OR UPDATE OF "document_id" ON "document_links"
  FOR EACH ROW EXECUTE FUNCTION document_links_set_user_id();

-- CreateIndex
CREATE UNIQUE INDEX "document_links_user_id_share_key_key" ON "document_links"("user_id", "share_key");

-- A link written by trip sharing names it.
ALTER TABLE "document_links" DROP CONSTRAINT "document_links_provenance_check";
ALTER TABLE "document_links" ADD CONSTRAINT "document_links_provenance_check" CHECK (
  "provenance" IN ('user', 'parser', 'suggestion', 'legacy', 'shared')
);

-- A notice may name a document. Mirrors schemas/sharing.ts; shareVocabulary.test.ts holds the two
-- together.
ALTER TABLE share_notices DROP CONSTRAINT share_notices_entity_type_check;
ALTER TABLE share_notices ADD CONSTRAINT share_notices_entity_type_check
  CHECK (entity_type IS NULL OR entity_type IN
    ('trip', 'flight', 'lodgingStay', 'cruise', 'rail', 'bus', 'ferry', 'rental', 'placeVisit', 'roadtrip', 'tour', 'stop', 'document'));
