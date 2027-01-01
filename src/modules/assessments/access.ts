import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import type { Prisma } from '../../generated/prisma/client';

/**
 * What a trainer or tutor may see and change in assessments (decision 44): what is for a track
 * they teach, and what they made themselves. Admins are not limited. Something with no track
 * that the caller did not make, such as an entry test for a whole cohort, is for admins only.
 * Outside the scope a record answers "not found", never "forbidden".
 */
export const seesEverything = (user: AuthenticatedUser): boolean => ADMIN_ROLES.includes(user.role);

const taught = (userId: string): Prisma.TrackWhereInput => ({
  tutors: { some: { tutor: { userId } } },
});

export const assessmentScope = (user: AuthenticatedUser): Prisma.AssessmentWhereInput =>
  seesEverything(user) ? {} : { OR: [{ track: taught(user.id) }, { createdById: user.id }] };

export const distributionScope = (
  user: AuthenticatedUser,
): Prisma.AssessmentDistributionWhereInput =>
  seesEverything(user) ? {} : { OR: [{ track: taught(user.id) }, { createdById: user.id }] };

/** An attempt belongs to the distribution it was taken under. */
export const sessionScope = (user: AuthenticatedUser): Prisma.AssessmentSessionWhereInput =>
  seesEverything(user) ? {} : { distribution: distributionScope(user) };

/**
 * A score is seen through the distribution it was earned under; one recorded without an attempt
 * (none are written today) through its assessment.
 */
export const scoreScope = (user: AuthenticatedUser): Prisma.AssessmentScoreWhereInput =>
  seesEverything(user)
    ? {}
    : {
        OR: [
          { session: sessionScope(user) },
          { sessionId: null, assessment: assessmentScope(user) },
        ],
      };

export const notYourTrack = (field: string) =>
  DomainError.validation(field, 'Choose a track you teach.');
