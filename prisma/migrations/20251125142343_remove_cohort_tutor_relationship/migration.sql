/*
  Warnings:

  - You are about to drop the column `track_id` on the `cohorts` table. All the data in the column will be lost.
  - You are about to drop the `cohort_tutors` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "cohort_tutors" DROP CONSTRAINT "cohort_tutors_cohort_id_fkey";

-- DropForeignKey
ALTER TABLE "cohort_tutors" DROP CONSTRAINT "cohort_tutors_tutor_id_fkey";

-- DropForeignKey
ALTER TABLE "cohorts" DROP CONSTRAINT "cohorts_track_id_fkey";

-- DropIndex
DROP INDEX "cohorts_track_id_idx";

-- AlterTable
ALTER TABLE "cohorts" DROP COLUMN "track_id";

-- DropTable
DROP TABLE "cohort_tutors";

-- CreateTable
CREATE TABLE "cohort_tracks" (
    "id" UUID NOT NULL,
    "cohort_id" UUID NOT NULL,
    "track_id" UUID NOT NULL,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cohort_tracks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "track_tutors" (
    "id" UUID NOT NULL,
    "track_id" UUID NOT NULL,
    "tutor_id" UUID NOT NULL,
    "role" TEXT,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "track_tutors_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cohort_tracks_cohort_id_idx" ON "cohort_tracks"("cohort_id");

-- CreateIndex
CREATE INDEX "cohort_tracks_track_id_idx" ON "cohort_tracks"("track_id");

-- CreateIndex
CREATE UNIQUE INDEX "cohort_tracks_cohort_id_track_id_key" ON "cohort_tracks"("cohort_id", "track_id");

-- CreateIndex
CREATE INDEX "track_tutors_track_id_idx" ON "track_tutors"("track_id");

-- CreateIndex
CREATE INDEX "track_tutors_tutor_id_idx" ON "track_tutors"("tutor_id");

-- CreateIndex
CREATE UNIQUE INDEX "track_tutors_track_id_tutor_id_key" ON "track_tutors"("track_id", "tutor_id");

-- AddForeignKey
ALTER TABLE "cohort_tracks" ADD CONSTRAINT "cohort_tracks_cohort_id_fkey" FOREIGN KEY ("cohort_id") REFERENCES "cohorts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cohort_tracks" ADD CONSTRAINT "cohort_tracks_track_id_fkey" FOREIGN KEY ("track_id") REFERENCES "tracks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "track_tutors" ADD CONSTRAINT "track_tutors_track_id_fkey" FOREIGN KEY ("track_id") REFERENCES "tracks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "track_tutors" ADD CONSTRAINT "track_tutors_tutor_id_fkey" FOREIGN KEY ("tutor_id") REFERENCES "tutors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
