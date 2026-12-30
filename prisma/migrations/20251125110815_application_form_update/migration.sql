/*
  Warnings:

  - You are about to drop the column `program` on the `application_forms` table. All the data in the column will be lost.
  - You are about to drop the column `schema` on the `application_forms` table. All the data in the column will be lost.
  - Added the required column `fields` to the `application_forms` table without a default value. This is not possible if the table is not empty.

*/
-- DropForeignKey
ALTER TABLE "tutor_availabilities" DROP CONSTRAINT "tutor_availabilities_tutor_id_fkey";

-- DropForeignKey
ALTER TABLE "tutor_documents" DROP CONSTRAINT "tutor_documents_tutor_id_fkey";

-- DropIndex
DROP INDEX "application_forms_program_idx";

-- AlterTable
ALTER TABLE "application_forms" DROP COLUMN "program",
DROP COLUMN "schema",
ADD COLUMN     "fields" JSONB NOT NULL;

-- AddForeignKey
ALTER TABLE "tutor_availabilities" ADD CONSTRAINT "tutor_availabilities_tutor_id_fkey" FOREIGN KEY ("tutor_id") REFERENCES "tutors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tutor_documents" ADD CONSTRAINT "tutor_documents_tutor_id_fkey" FOREIGN KEY ("tutor_id") REFERENCES "tutors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
