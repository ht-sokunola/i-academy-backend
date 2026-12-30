-- AlterTable
ALTER TABLE "application_documents" ADD COLUMN "review_status" TEXT;
ALTER TABLE "application_documents" ADD COLUMN "reviewed_by" UUID;
ALTER TABLE "application_documents" ADD COLUMN "reviewed_at" TIMESTAMP(3);
ALTER TABLE "application_documents" ADD COLUMN "rejection_reason" TEXT;
