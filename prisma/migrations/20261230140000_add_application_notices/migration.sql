-- One row per email an application has been sent about its entry test, so each goes out once.
-- Additive: a new type and a new table; nothing existing changes.

-- CreateEnum
CREATE TYPE "ApplicationNoticeKind" AS ENUM ('ASSESSMENT_REMINDER', 'ASSESSMENT_EXPIRED', 'ASSESSMENT_GRADED');

-- CreateTable
CREATE TABLE "application_notices" (
    "id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "kind" "ApplicationNoticeKind" NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "application_notices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "application_notices_application_id_kind_key" ON "application_notices"("application_id", "kind");

-- AddForeignKey
ALTER TABLE "application_notices" ADD CONSTRAINT "application_notices_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
