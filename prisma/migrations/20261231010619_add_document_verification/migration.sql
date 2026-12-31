-- CreateEnum
CREATE TYPE "DocumentVerificationStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "document_verifications" (
    "id" UUID NOT NULL,
    "application_document_id" UUID,
    "student_document_id" UUID,
    "task_id" UUID NOT NULL,
    "status" "DocumentVerificationStatus" NOT NULL DEFAULT 'PENDING',
    "expected_type" VARCHAR(100),
    "detected_type" VARCHAR(100),
    "confidence" DOUBLE PRECISION,
    "signature_detected" BOOLEAN,
    "extracted_enc" TEXT,
    "result" VARCHAR(20),
    "reasons" JSONB,
    "reader" VARCHAR(40),
    "error" VARCHAR(500),
    "decision" VARCHAR(20),
    "decision_note" VARCHAR(1000),
    "decided_by_id" UUID,
    "decided_at" TIMESTAMP(3),
    "requested_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL,
    "queued_at" TIMESTAMP(3) NOT NULL,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "document_verifications_application_document_id_key" ON "document_verifications"("application_document_id");

-- CreateIndex
CREATE UNIQUE INDEX "document_verifications_student_document_id_key" ON "document_verifications"("student_document_id");

-- CreateIndex
CREATE UNIQUE INDEX "document_verifications_task_id_key" ON "document_verifications"("task_id");

-- CreateIndex
CREATE INDEX "document_verifications_status_queued_at_idx" ON "document_verifications"("status", "queued_at");

-- CreateIndex
CREATE INDEX "document_verifications_created_at_idx" ON "document_verifications"("created_at");

-- AddForeignKey
ALTER TABLE "document_verifications" ADD CONSTRAINT "document_verifications_application_document_id_fkey" FOREIGN KEY ("application_document_id") REFERENCES "application_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_verifications" ADD CONSTRAINT "document_verifications_student_document_id_fkey" FOREIGN KEY ("student_document_id") REFERENCES "student_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A check belongs to exactly one document: an application's or a student's.
ALTER TABLE "document_verifications" ADD CONSTRAINT "document_verifications_one_document_check"
  CHECK (num_nonnulls("application_document_id", "student_document_id") = 1);
