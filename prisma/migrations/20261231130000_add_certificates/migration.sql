-- CreateEnum
CREATE TYPE "CertificateStatus" AS ENUM ('ISSUED', 'REVOKED');

-- CreateTable
CREATE TABLE "certificates" (
    "id" UUID NOT NULL,
    "code" VARCHAR(16) NOT NULL,
    "serial" VARCHAR(32) NOT NULL,
    "student_id" UUID NOT NULL,
    "cohort_id" UUID NOT NULL,
    "track_id" UUID NOT NULL,
    "recipient_name" VARCHAR(200) NOT NULL,
    "track_name" VARCHAR(200) NOT NULL,
    "cohort_name" VARCHAR(200) NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "status" "CertificateStatus" NOT NULL DEFAULT 'ISSUED',
    "issued_at" TIMESTAMP(3) NOT NULL,
    "issued_by_id" UUID NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "revoked_by_id" UUID,
    "revoked_reason" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "certificates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "certificates_code_key" ON "certificates"("code");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_serial_key" ON "certificates"("serial");

-- CreateIndex
CREATE INDEX "certificates_student_id_idx" ON "certificates"("student_id");

-- CreateIndex
CREATE INDEX "certificates_cohort_id_track_id_idx" ON "certificates"("cohort_id", "track_id");

-- CreateIndex
CREATE INDEX "certificates_status_issued_at_idx" ON "certificates"("status", "issued_at");

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_cohort_id_fkey" FOREIGN KEY ("cohort_id") REFERENCES "cohorts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_track_id_fkey" FOREIGN KEY ("track_id") REFERENCES "tracks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_revoked_by_id_fkey" FOREIGN KEY ("revoked_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- One live certificate per student, cohort and track. A revoked one does not count, so a
-- certificate can be issued again after a revocation. Prisma's schema cannot express a
-- partial index, so it lives here only.
CREATE UNIQUE INDEX "certificates_one_live_per_student_cohort_track"
    ON "certificates"("student_id", "cohort_id", "track_id")
    WHERE "status" = 'ISSUED';

-- The running number in a certificate's serial (HTA-CERT-2026-000123). It never restarts, so
-- a serial is unique whatever the year.
CREATE SEQUENCE "certificate_serial_seq" AS BIGINT START WITH 1 INCREMENT BY 1;
