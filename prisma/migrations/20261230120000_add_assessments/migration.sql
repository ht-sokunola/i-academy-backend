-- CreateEnum
CREATE TYPE "AssessmentStatus" AS ENUM ('GENERATING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "AssessmentTargetType" AS ENUM ('GROUP', 'INDIVIDUAL');

-- CreateEnum
CREATE TYPE "AssessmentDistributionStatus" AS ENUM ('DRAFT', 'ACTIVE', 'CLOSED');

-- CreateEnum
CREATE TYPE "AssessmentAssignmentStatus" AS ENUM ('ASSIGNED', 'STARTED', 'IN_PROGRESS', 'COMPLETED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "AssessmentSessionStatus" AS ENUM ('STARTED', 'IN_PROGRESS', 'SUBMITTED', 'SCORING', 'COMPLETED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "AssessmentTaskKind" AS ENUM ('GENERATE', 'PUBLISH', 'SCORE');

-- CreateEnum
CREATE TYPE "AssessmentTaskStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "assessments" (
    "id" UUID NOT NULL,
    "course_type" VARCHAR(120) NOT NULL,
    "difficulty" VARCHAR(40) NOT NULL,
    "question_type" VARCHAR(40) NOT NULL,
    "candidate_level" VARCHAR(120),
    "focus_areas" TEXT[],
    "variant" VARCHAR(40) NOT NULL,
    "num_questions" INTEGER NOT NULL,
    "estimated_duration" INTEGER NOT NULL,
    "status" "AssessmentStatus" NOT NULL DEFAULT 'GENERATING',
    "failure_reason" VARCHAR(500),
    "cohort_id" UUID,
    "track_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "generated_at" TIMESTAMP(3),

    CONSTRAINT "assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_questions" (
    "id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "key" VARCHAR(20) NOT NULL,
    "position" INTEGER NOT NULL,
    "type" VARCHAR(40) NOT NULL,
    "question" TEXT NOT NULL,
    "options" JSONB NOT NULL,
    "correct_answer" TEXT NOT NULL,
    "explanation" TEXT NOT NULL,
    "difficulty" VARCHAR(40) NOT NULL,
    "topic" VARCHAR(200) NOT NULL,

    CONSTRAINT "assessment_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_distributions" (
    "id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "target_type" "AssessmentTargetType" NOT NULL DEFAULT 'GROUP',
    "cohort_id" UUID,
    "track_id" UUID,
    "status" "AssessmentDistributionStatus" NOT NULL DEFAULT 'DRAFT',
    "available_from" TIMESTAMP(3),
    "available_until" TIMESTAMP(3),
    "max_attempts" INTEGER NOT NULL DEFAULT 1,
    "time_limit_minutes" INTEGER,
    "passing_score" INTEGER NOT NULL DEFAULT 70,
    "is_proctored" BOOLEAN NOT NULL DEFAULT false,
    "shuffle_questions" BOOLEAN NOT NULL DEFAULT false,
    "shuffle_options" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "published_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),

    CONSTRAINT "assessment_distributions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_assignments" (
    "id" UUID NOT NULL,
    "distribution_id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "user_id" UUID,
    "application_id" UUID,
    "email" VARCHAR(254) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "status" "AssessmentAssignmentStatus" NOT NULL DEFAULT 'ASSIGNED',
    "attempts_used" INTEGER NOT NULL DEFAULT 0,
    "best_score" DOUBLE PRECISION,
    "latest_score" DOUBLE PRECISION,
    "passed" BOOLEAN,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "assessment_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_sessions" (
    "id" UUID NOT NULL,
    "assignment_id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "distribution_id" UUID NOT NULL,
    "user_id" UUID,
    "status" "AssessmentSessionStatus" NOT NULL DEFAULT 'STARTED',
    "question_order" TEXT[],
    "answers" JSONB NOT NULL DEFAULT '{}',
    "time_limit_minutes" INTEGER NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "saved_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "assessment_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_scores" (
    "id" SERIAL NOT NULL,
    "assessment_id" UUID NOT NULL,
    "session_id" UUID,
    "assignment_id" UUID,
    "email" VARCHAR(254),
    "total_questions" INTEGER NOT NULL,
    "correct_answers" INTEGER NOT NULL,
    "incorrect_answers" INTEGER NOT NULL,
    "score_percentage" DOUBLE PRECISION NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "passing_score" INTEGER NOT NULL,
    "detailed_results" JSONB NOT NULL,
    "scored_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assessment_scores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_proctoring_events" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "event_type" VARCHAR(60) NOT NULL,
    "event_data" JSONB,
    "is_violation" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assessment_proctoring_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_tasks" (
    "id" UUID NOT NULL,
    "kind" "AssessmentTaskKind" NOT NULL,
    "status" "AssessmentTaskStatus" NOT NULL DEFAULT 'PENDING',
    "assessment_id" UUID,
    "distribution_id" UUID,
    "session_id" UUID,
    "result" JSONB,
    "error" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "assessment_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "assessments_status_created_at_idx" ON "assessments"("status", "created_at");

-- CreateIndex
CREATE INDEX "assessments_cohort_id_idx" ON "assessments"("cohort_id");

-- CreateIndex
CREATE INDEX "assessments_track_id_idx" ON "assessments"("track_id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_questions_assessment_id_key_key" ON "assessment_questions"("assessment_id", "key");

-- CreateIndex
CREATE INDEX "assessment_distributions_assessment_id_idx" ON "assessment_distributions"("assessment_id");

-- CreateIndex
CREATE INDEX "assessment_distributions_cohort_id_status_idx" ON "assessment_distributions"("cohort_id", "status");

-- CreateIndex
CREATE INDEX "assessment_assignments_user_id_idx" ON "assessment_assignments"("user_id");

-- CreateIndex
CREATE INDEX "assessment_assignments_application_id_idx" ON "assessment_assignments"("application_id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_assignments_distribution_id_email_key" ON "assessment_assignments"("distribution_id", "email");

-- CreateIndex
CREATE INDEX "assessment_sessions_assignment_id_idx" ON "assessment_sessions"("assignment_id");

-- CreateIndex
CREATE INDEX "assessment_sessions_status_expires_at_idx" ON "assessment_sessions"("status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_scores_session_id_key" ON "assessment_scores"("session_id");

-- CreateIndex
CREATE INDEX "assessment_scores_assessment_id_scored_at_idx" ON "assessment_scores"("assessment_id", "scored_at");

-- CreateIndex
CREATE INDEX "assessment_scores_assignment_id_idx" ON "assessment_scores"("assignment_id");

-- CreateIndex
CREATE INDEX "assessment_proctoring_events_session_id_created_at_idx" ON "assessment_proctoring_events"("session_id", "created_at");

-- CreateIndex
CREATE INDEX "assessment_tasks_assessment_id_idx" ON "assessment_tasks"("assessment_id");

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_cohort_id_fkey" FOREIGN KEY ("cohort_id") REFERENCES "cohorts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_track_id_fkey" FOREIGN KEY ("track_id") REFERENCES "tracks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_questions" ADD CONSTRAINT "assessment_questions_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_distributions" ADD CONSTRAINT "assessment_distributions_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "assessments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_distributions" ADD CONSTRAINT "assessment_distributions_cohort_id_fkey" FOREIGN KEY ("cohort_id") REFERENCES "cohorts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_distributions" ADD CONSTRAINT "assessment_distributions_track_id_fkey" FOREIGN KEY ("track_id") REFERENCES "tracks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_assignments" ADD CONSTRAINT "assessment_assignments_distribution_id_fkey" FOREIGN KEY ("distribution_id") REFERENCES "assessment_distributions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_assignments" ADD CONSTRAINT "assessment_assignments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_assignments" ADD CONSTRAINT "assessment_assignments_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_sessions" ADD CONSTRAINT "assessment_sessions_assignment_id_fkey" FOREIGN KEY ("assignment_id") REFERENCES "assessment_assignments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_sessions" ADD CONSTRAINT "assessment_sessions_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "assessments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_sessions" ADD CONSTRAINT "assessment_sessions_distribution_id_fkey" FOREIGN KEY ("distribution_id") REFERENCES "assessment_distributions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_scores" ADD CONSTRAINT "assessment_scores_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "assessments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_scores" ADD CONSTRAINT "assessment_scores_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "assessment_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_proctoring_events" ADD CONSTRAINT "assessment_proctoring_events_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "assessment_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

