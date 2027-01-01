-- When a cohort's entry tests open and close. Null on cohorts saved before this existed.
ALTER TABLE "cohorts"
  ADD COLUMN "entry_test_start_at" TIMESTAMP(3),
  ADD COLUMN "entry_test_end_at" TIMESTAMP(3);
