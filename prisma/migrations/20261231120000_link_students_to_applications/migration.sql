-- Links a student to the application they came from. Written by hand to be safe on a live
-- table: a nullable column with no default (a catalogue change only, no rewrite), then the
-- backfill, then the unique index and the foreign key.

-- 1. The column.
ALTER TABLE "students" ADD COLUMN "application_id" UUID;

-- 2a. Backfill from the note the admission step leaves on the application
--     (`metadata.studentId`). Only where exactly one application names the student.
WITH named AS (
    SELECT a."id" AS application_id,
           s."id" AS student_id,
           COUNT(*) OVER (PARTITION BY s."id") AS applications_for_student
    FROM "applications" a
    JOIN "students" s ON s."id"::text = a."metadata"->>'studentId'
    WHERE jsonb_typeof(a."metadata") = 'object'
)
UPDATE "students" s
SET "application_id" = named.application_id
FROM named
WHERE named.student_id = s."id"
  AND named.applications_for_student = 1;

-- 2b. Backfill the rest by email, only where the match is exact both ways: one application
--     with that email, one student with that email, and the application not already taken.
WITH by_email AS (
    SELECT s."id" AS student_id,
           a."id" AS application_id,
           COUNT(*) OVER (PARTITION BY s."id") AS applications_for_student,
           COUNT(*) OVER (PARTITION BY a."id") AS students_for_application
    FROM "students" s
    JOIN "users" u ON u."id" = s."user_id"
    JOIN "applications" a ON LOWER(a."applicant_email") = LOWER(u."email")
    WHERE s."application_id" IS NULL
)
UPDATE "students" s
SET "application_id" = by_email.application_id
FROM by_email
WHERE by_email.student_id = s."id"
  AND by_email.applications_for_student = 1
  AND by_email.students_for_application = 1
  AND NOT EXISTS (
      SELECT 1 FROM "students" taken WHERE taken."application_id" = by_email.application_id
  );

-- 3. One student per application. (On a very large table, build this index CONCURRENTLY by
--    hand first; Prisma runs a migration in one transaction, where CONCURRENTLY is not allowed.)
CREATE UNIQUE INDEX "students_application_id_key" ON "students"("application_id");

-- 4. The foreign key, added unchecked so existing writes are not blocked for the scan, then
--    validated, which takes only a light lock.
ALTER TABLE "students" ADD CONSTRAINT "students_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE "students" VALIDATE CONSTRAINT "students_application_id_fkey";
