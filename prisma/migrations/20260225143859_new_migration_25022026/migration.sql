-- AlterTable
ALTER TABLE "applications" ADD COLUMN     "track_id" UUID;

-- AlterTable
ALTER TABLE "students" ADD COLUMN     "cohort_id" UUID,
ADD COLUMN     "track_id" UUID;

-- CreateIndex
CREATE INDEX "applications_track_id_idx" ON "applications"("track_id");

-- CreateIndex
CREATE INDEX "students_cohort_id_idx" ON "students"("cohort_id");

-- CreateIndex
CREATE INDEX "students_track_id_idx" ON "students"("track_id");

-- AddForeignKey
ALTER TABLE "applications" ADD CONSTRAINT "applications_track_id_fkey" FOREIGN KEY ("track_id") REFERENCES "tracks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "students" ADD CONSTRAINT "students_cohort_id_fkey" FOREIGN KEY ("cohort_id") REFERENCES "cohorts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "students" ADD CONSTRAINT "students_track_id_fkey" FOREIGN KEY ("track_id") REFERENCES "tracks"("id") ON DELETE SET NULL ON UPDATE CASCADE;
