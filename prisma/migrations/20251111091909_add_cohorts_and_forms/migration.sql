-- CreateEnum
CREATE TYPE "CohortStatus" AS ENUM ('DRAFT', 'UPCOMING', 'ACTIVE', 'COMPLETED');

-- DropForeignKey
ALTER TABLE "student_documents" DROP CONSTRAINT "student_documents_student_id_fkey";

-- DropIndex
DROP INDEX "student_documents_student_id_idx";

-- AlterTable
ALTER TABLE "applications" ADD COLUMN     "application_form_id" UUID,
ADD COLUMN     "cohort_id" UUID,
ADD COLUMN     "responses" JSONB;

-- CreateTable
CREATE TABLE "application_forms" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "program" TEXT NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "schema" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "application_forms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cohorts" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "program" TEXT NOT NULL,
    "track" TEXT,
    "instructor_name" TEXT,
    "start_date" TIMESTAMP(3) NOT NULL,
    "end_date" TIMESTAMP(3) NOT NULL,
    "max_students" INTEGER NOT NULL,
    "status" "CohortStatus" NOT NULL DEFAULT 'DRAFT',
    "accepting_applications" BOOLEAN NOT NULL DEFAULT false,
    "application_start_at" TIMESTAMP(3),
    "application_end_at" TIMESTAMP(3),
    "application_form_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cohorts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "application_forms_program_idx" ON "application_forms"("program");

-- CreateIndex
CREATE INDEX "cohorts_program_idx" ON "cohorts"("program");

-- CreateIndex
CREATE INDEX "cohorts_status_idx" ON "cohorts"("status");

-- CreateIndex
CREATE INDEX "cohorts_application_form_id_idx" ON "cohorts"("application_form_id");

-- CreateIndex
CREATE INDEX "applications_cohort_id_idx" ON "applications"("cohort_id");

-- CreateIndex
CREATE INDEX "applications_application_form_id_idx" ON "applications"("application_form_id");

-- AddForeignKey
ALTER TABLE "applications" ADD CONSTRAINT "applications_cohort_id_fkey" FOREIGN KEY ("cohort_id") REFERENCES "cohorts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applications" ADD CONSTRAINT "applications_application_form_id_fkey" FOREIGN KEY ("application_form_id") REFERENCES "application_forms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_documents" ADD CONSTRAINT "student_documents_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cohorts" ADD CONSTRAINT "cohorts_application_form_id_fkey" FOREIGN KEY ("application_form_id") REFERENCES "application_forms"("id") ON DELETE SET NULL ON UPDATE CASCADE;
