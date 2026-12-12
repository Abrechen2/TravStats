-- Zone completion (spec 2026-12-11-zone-completeness, job 2): one dry run per account over the
-- entries whose place zone is missing, with the before-image of every touched column. Additive:
-- two new tables, no existing row changes here. The apply runs only after the account confirms.

-- CreateTable
CREATE TABLE "zone_completion_runs" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'dry_run',
    "tzdata" TEXT,
    "resolver" TEXT NOT NULL,
    "counts" JSONB NOT NULL,
    "total" INTEGER NOT NULL DEFAULT 0,
    "done" INTEGER NOT NULL DEFAULT 0,
    "applied" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmed_at" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "undone_at" TIMESTAMP(3),

    CONSTRAINT "zone_completion_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "zone_completion_rows" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "row_id" TEXT NOT NULL,
    "part" TEXT NOT NULL,
    "classification" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "exception" TEXT,
    "zone" TEXT,
    "zone_source" TEXT,
    "candidates" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "row_hash" TEXT NOT NULL,
    "before" JSONB NOT NULL,
    "proposal" JSONB,
    "sample" JSONB,
    "days" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "link" TEXT,
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "after_hash" TEXT,
    "applied_at" TIMESTAMP(3),
    "undone_at" TIMESTAMP(3),

    CONSTRAINT "zone_completion_rows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "zone_completion_runs_user_id_created_at_idx" ON "zone_completion_runs"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "zone_completion_runs_status_idx" ON "zone_completion_runs"("status");

-- CreateIndex
CREATE INDEX "zone_completion_rows_run_id_action_idx" ON "zone_completion_rows"("run_id", "action");

-- CreateIndex
CREATE INDEX "zone_completion_rows_domain_row_id_idx" ON "zone_completion_rows"("domain", "row_id");

-- AddForeignKey
ALTER TABLE "zone_completion_runs" ADD CONSTRAINT "zone_completion_runs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "zone_completion_rows" ADD CONSTRAINT "zone_completion_rows_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "zone_completion_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
