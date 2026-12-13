-- A flight whose times the zone completion wrote without proof (no document, no schedule
-- witness) is marked, so the logbook can list it until the account edits or confirms it.
ALTER TABLE "flights" ADD COLUMN "time_unconfirmed" BOOLEAN NOT NULL DEFAULT false;
