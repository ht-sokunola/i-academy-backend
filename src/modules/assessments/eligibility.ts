import type { Prisma } from '../../generated/prisma/client';
import { StudentStatus } from '../../generated/prisma/enums';

/**
 * Who "the students of a cohort" are when an assessment is given to that cohort (decision 40).
 *
 * Only an enrolled student. Someone still onboarding (`ONBOARDING*`, including
 * `ONBOARDING_ACCEPTED`, whose documents are approved but who has not been enrolled) is not a
 * student yet; someone who graduated or withdrew no longer is. Publishing, the assignment made
 * when a student opens their assessments, starting by distribution id and the worker's tidy-up
 * all read this file, so they cannot disagree.
 *
 * It covers assessments given to a cohort (`GROUP`). A person staff name on an `INDIVIDUAL`
 * distribution was chosen by hand and is not checked against it.
 */
export const ASSESSMENT_ELIGIBLE_STATUSES: readonly StudentStatus[] = [StudentStatus.ENROLLED];

export const isAssessmentEligible = (status: StudentStatus): boolean =>
  ASSESSMENT_ELIGIBLE_STATUSES.includes(status);

/** The students an assessment for this cohort (and track, when it names one) is for. */
export function assessmentStudents(
  cohortId: string,
  trackId: string | null,
): Prisma.StudentWhereInput {
  return {
    cohortId,
    ...(trackId ? { trackId } : {}),
    status: { in: [...ASSESSMENT_ELIGIBLE_STATUSES] },
  };
}

/** A student record that no longer (or does not yet) receive a cohort's assessments. */
export const NOT_ASSESSMENT_ELIGIBLE = {
  status: { notIn: [...ASSESSMENT_ELIGIBLE_STATUSES] },
} satisfies Prisma.StudentWhereInput;
