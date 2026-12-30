/*
  Warnings:

  - You are about to drop the column `program` on the `cohorts` table. All the data in the column will be lost.
  - Added the required column `description` to the `cohorts` table without a default value. This is not possible if the table is not empty.

*/
-- DropIndex
DROP INDEX "cohorts_program_idx";

-- AlterTable
ALTER TABLE "cohorts" DROP COLUMN "program",
ADD COLUMN     "description" TEXT NOT NULL;

-- CreateTable
CREATE TABLE "cohort_tutors" (
    "id" UUID NOT NULL,
    "cohort_id" UUID NOT NULL,
    "tutor_id" UUID NOT NULL,
    "role" TEXT,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cohort_tutors_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cohort_tutors_cohort_id_idx" ON "cohort_tutors"("cohort_id");

-- CreateIndex
CREATE INDEX "cohort_tutors_tutor_id_idx" ON "cohort_tutors"("tutor_id");

-- CreateIndex
CREATE UNIQUE INDEX "cohort_tutors_cohort_id_tutor_id_key" ON "cohort_tutors"("cohort_id", "tutor_id");

-- AddForeignKey
ALTER TABLE "cohort_tutors" ADD CONSTRAINT "cohort_tutors_cohort_id_fkey" FOREIGN KEY ("cohort_id") REFERENCES "cohorts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cohort_tutors" ADD CONSTRAINT "cohort_tutors_tutor_id_fkey" FOREIGN KEY ("tutor_id") REFERENCES "tutors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
