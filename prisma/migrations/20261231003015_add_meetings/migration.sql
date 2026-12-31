-- CreateTable
CREATE TABLE "meeting_provider_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "provider" VARCHAR(20) NOT NULL DEFAULT 'none',
    "zoom" TEXT,
    "google_meet" TEXT,
    "teams" TEXT,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meeting_provider_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meetings" (
    "id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" VARCHAR(2000) NOT NULL DEFAULT '',
    "meeting_type" VARCHAR(20) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "start_time" TIMESTAMP(3) NOT NULL,
    "end_time" TIMESTAMP(3) NOT NULL,
    "timezone" VARCHAR(64) NOT NULL,
    "provider" VARCHAR(20) NOT NULL,
    "provider_meeting_id" VARCHAR(500) NOT NULL,
    "join_url" VARCHAR(2000) NOT NULL,
    "host_url" VARCHAR(2000),
    "passcode" VARCHAR(100),
    "cohort_id" UUID,
    "track_id" UUID,
    "organizer_id" UUID NOT NULL,
    "organizer_email" VARCHAR(320) NOT NULL,
    "organizer_name" VARCHAR(200) NOT NULL,
    "is_recording_enabled" BOOLEAN NOT NULL DEFAULT false,
    "join_before_host" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "cancelled_at" TIMESTAMP(3),
    "cancellation_reason" VARCHAR(500),

    CONSTRAINT "meetings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meeting_participants" (
    "meeting_id" UUID NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "user_id" UUID,
    "name" VARCHAR(200),
    "role" VARCHAR(20) NOT NULL,
    "attended" BOOLEAN,
    "join_time" TIMESTAMP(3),
    "leave_time" TIMESTAMP(3),

    CONSTRAINT "meeting_participants_pkey" PRIMARY KEY ("meeting_id","email")
);

-- CreateTable
CREATE TABLE "meeting_attendance_settings" (
    "scope_key" VARCHAR(64) NOT NULL,
    "values" JSONB NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meeting_attendance_settings_pkey" PRIMARY KEY ("scope_key")
);

-- CreateIndex
CREATE INDEX "meetings_start_time_idx" ON "meetings"("start_time");

-- CreateIndex
CREATE INDEX "meetings_cohort_id_start_time_idx" ON "meetings"("cohort_id", "start_time");

-- CreateIndex
CREATE INDEX "meetings_organizer_id_start_time_idx" ON "meetings"("organizer_id", "start_time");

-- CreateIndex
CREATE INDEX "meeting_participants_user_id_idx" ON "meeting_participants"("user_id");

-- AddForeignKey
ALTER TABLE "meeting_participants" ADD CONSTRAINT "meeting_participants_meeting_id_fkey" FOREIGN KEY ("meeting_id") REFERENCES "meetings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
