-- CreateTable
CREATE TABLE "mail_import_runs" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "total" INTEGER NOT NULL,
    "done" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'running',
    "error" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "mail_import_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mail_import_results" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "run_id" TEXT,
    "message_id" TEXT,
    "candidate_id" TEXT,
    "state" TEXT NOT NULL,
    "kind" TEXT,
    "provider" TEXT,
    "start_date" TEXT,
    "end_date" TEXT,
    "label" TEXT,
    "booking_reference" TEXT,
    "existing_entry" JSONB,
    "candidates" JSONB NOT NULL DEFAULT '[]',
    "suggested_trips" JSONB NOT NULL DEFAULT '[]',
    "change" JSONB,
    "error_code" TEXT,
    "error_retryable" BOOLEAN NOT NULL DEFAULT false,
    "document_id" TEXT,
    "resolution" TEXT,
    "resolved_at" TIMESTAMP(3),
    "resolved_entry" JSONB,
    "auto" BOOLEAN NOT NULL DEFAULT false,
    "dismiss_reason" TEXT,
    "undo_token" TEXT,
    "undo_data" JSONB,
    "evaluated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mail_import_results_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mail_import_runs_user_id_started_at_idx" ON "mail_import_runs"("user_id", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "mail_import_results_message_id_key" ON "mail_import_results"("message_id");

-- CreateIndex
CREATE UNIQUE INDEX "mail_import_results_candidate_id_key" ON "mail_import_results"("candidate_id");

-- CreateIndex
CREATE UNIQUE INDEX "mail_import_results_undo_token_key" ON "mail_import_results"("undo_token");

-- CreateIndex
CREATE INDEX "mail_import_results_user_id_resolution_idx" ON "mail_import_results"("user_id", "resolution");

-- CreateIndex
CREATE INDEX "mail_import_results_run_id_evaluated_at_idx" ON "mail_import_results"("run_id", "evaluated_at");

-- AddForeignKey
ALTER TABLE "mail_import_runs" ADD CONSTRAINT "mail_import_runs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_import_results" ADD CONSTRAINT "mail_import_results_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_import_results" ADD CONSTRAINT "mail_import_results_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "mail_import_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_import_results" ADD CONSTRAINT "mail_import_results_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "mail_intake_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_import_results" ADD CONSTRAINT "mail_import_results_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "mail_intake_candidates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
