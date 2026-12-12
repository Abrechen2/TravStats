-- Progress of the whole-history re-cut for the Hintergrundaufgaben page. Additive and nullable:
-- a row closed before this migration keeps NULL and reads as "done" without a counter.
ALTER TABLE "travel_day_recuts" ADD COLUMN "days_total" INTEGER,
ADD COLUMN "days_done" INTEGER;
