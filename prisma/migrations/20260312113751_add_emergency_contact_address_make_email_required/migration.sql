/*
  Warnings:

  - Made the column `email` on table `emergency_contacts` required. This step will fail if there are existing NULL values in that column.

*/
-- AlterTable
ALTER TABLE "emergency_contacts" ADD COLUMN     "address" TEXT NOT NULL DEFAULT '',
ALTER COLUMN "email" SET NOT NULL;
