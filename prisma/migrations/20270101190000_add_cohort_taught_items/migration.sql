-- Syllabus items a cohort has been taught, as its tutors mark them.
CREATE TABLE "cohort_taught_items" (
    "id" UUID NOT NULL,
    "cohort_id" UUID NOT NULL,
    "track_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "taught_at" TIMESTAMP(3) NOT NULL,
    "marked_by_id" UUID,

    CONSTRAINT "cohort_taught_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "cohort_taught_items_cohort_id_track_id_title_key" ON "cohort_taught_items"("cohort_id", "track_id", "title");
CREATE INDEX "cohort_taught_items_track_id_idx" ON "cohort_taught_items"("track_id");
ALTER TABLE "cohort_taught_items" ADD CONSTRAINT "cohort_taught_items_cohort_id_fkey" FOREIGN KEY ("cohort_id") REFERENCES "cohorts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "cohort_taught_items" ADD CONSTRAINT "cohort_taught_items_track_id_fkey" FOREIGN KEY ("track_id") REFERENCES "tracks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "cohort_taught_items" ADD CONSTRAINT "cohort_taught_items_marked_by_id_fkey" FOREIGN KEY ("marked_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
