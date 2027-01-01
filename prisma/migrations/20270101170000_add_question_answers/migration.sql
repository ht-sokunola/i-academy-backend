-- Every right option of a multiple selection, or every accepted form of a short answer.
ALTER TABLE "assessment_questions" ADD COLUMN "correct_answers" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
