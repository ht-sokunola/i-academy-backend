-- AlterTable
ALTER TABLE "application_documents" ADD COLUMN     "classification_confidence" DOUBLE PRECISION,
ADD COLUMN     "classified_type" TEXT,
ADD COLUMN     "extracted_text" TEXT,
ADD COLUMN     "extraction_method" TEXT,
ADD COLUMN     "ocr_error" TEXT,
ADD COLUMN     "ocr_metadata" JSONB,
ADD COLUMN     "ocr_processed_at" TIMESTAMP(3),
ADD COLUMN     "ocr_status" TEXT,
ADD COLUMN     "signature_confidence" DOUBLE PRECISION,
ADD COLUMN     "signature_detected" BOOLEAN;

-- AlterTable
ALTER TABLE "profiles" ADD COLUMN     "gender" TEXT;

-- AlterTable
ALTER TABLE "students" ADD COLUMN     "extras" JSONB,
ADD COLUMN     "graduation_date" TIMESTAMP(3);
