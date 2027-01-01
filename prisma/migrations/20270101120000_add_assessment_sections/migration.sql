-- An entry test has two sections, each with its own size. Null on a test without sections.
ALTER TABLE "assessments" ADD COLUMN "knowledge_questions" INTEGER,
                          ADD COLUMN "aptitude_questions" INTEGER;
ALTER TABLE "assessment_questions" ADD COLUMN "section" VARCHAR(40);

-- The sizes used for the entry tests written by themselves when a cohort becomes active.
ALTER TABLE "cohorts" ADD COLUMN "entry_knowledge_questions" INTEGER NOT NULL DEFAULT 10,
                      ADD COLUMN "entry_aptitude_questions" INTEGER NOT NULL DEFAULT 10;

-- Someone invited by name, not because their cohort was. Kept on the emails after withdrawing.
ALTER TABLE "meeting_participants" ADD COLUMN "named" BOOLEAN NOT NULL DEFAULT false;
