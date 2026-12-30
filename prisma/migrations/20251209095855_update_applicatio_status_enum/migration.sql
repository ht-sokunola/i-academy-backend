-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ApplicationStatus" ADD VALUE 'ASSESSMENT_SCHEDULED';
ALTER TYPE "ApplicationStatus" ADD VALUE 'ASSESSMENT_SUBMITTED';
ALTER TYPE "ApplicationStatus" ADD VALUE 'INTERVIEW_SCHEDULED';
ALTER TYPE "ApplicationStatus" ADD VALUE 'ADMISSION_OFFERED';
ALTER TYPE "ApplicationStatus" ADD VALUE 'ADMISSION_ACCEPTED';
ALTER TYPE "ApplicationStatus" ADD VALUE 'ADMISSION_REJECTED';
