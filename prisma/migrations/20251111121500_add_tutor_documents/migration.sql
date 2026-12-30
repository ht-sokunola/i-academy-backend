-- CreateEnum
CREATE TYPE "TutorDocumentCategory" AS ENUM ('NDA', 'BACKGROUND_CHECK', 'CERTIFICATION', 'OTHER');

-- CreateTable
CREATE TABLE "tutor_documents" (
    "id" UUID NOT NULL,
    "tutor_id" UUID NOT NULL,
    "file_key" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "file_type" TEXT,
    "category" "TutorDocumentCategory",
    "expires_at" TIMESTAMP(3),
    "metadata" JSONB,
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tutor_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tutor_documents_tutor_id_idx" ON "tutor_documents"("tutor_id");

-- AddForeignKey
ALTER TABLE "tutor_documents" ADD CONSTRAINT "tutor_documents_tutor_id_fkey" FOREIGN KEY ("tutor_id") REFERENCES "tutors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

