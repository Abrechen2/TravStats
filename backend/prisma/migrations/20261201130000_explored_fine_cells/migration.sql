-- Additive only. Existing days are backfilled by the bounded projection scheduler
-- using its new explored completion bit (64); no point scan runs in this migration.
CREATE TABLE "travtrack_explored_fine_cells" (
  "user_id" TEXT NOT NULL,
  "day" DATE NOT NULL,
  "x" INTEGER NOT NULL,
  "y" INTEGER NOT NULL,
  CONSTRAINT "travtrack_explored_fine_cells_pkey" PRIMARY KEY ("user_id", "day", "x", "y"),
  CONSTRAINT "travtrack_explored_fine_cells_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "travtrack_explored_fine_cells_user_id_x_y_idx" ON "travtrack_explored_fine_cells"("user_id", "x", "y");
