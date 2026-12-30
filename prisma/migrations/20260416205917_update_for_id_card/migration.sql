/*
  Warnings:

  - You are about to drop the `course_module_contents` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "course_module_contents" DROP CONSTRAINT "course_module_contents_module_id_fkey";

-- DropTable
DROP TABLE "course_module_contents";

-- DropEnum
DROP TYPE "ContentType";
