import { Role, UserStatus } from '../../generated/prisma/enums';
import type { UserAccount } from './user-account.repository';

/** The user as the portal frontend knows it (login, refresh and `GET /auth/me`). */
export interface AuthUser {
  id: string;
  email: string;
  role: Role;
  status: UserStatus;
  firstName: string | null;
  lastName: string | null;
  lastLogin: string | null;
  /** Student: ONBOARDING, ENROLLED, …; tutor or trainer: INVITED, ACTIVE, … */
  roleStatus: string | null;
  /** The student or tutor id that belongs to this user. */
  roleProfileId: string | null;
}

export function toAuthUser(user: UserAccount): AuthUser {
  let roleStatus: string | null = null;
  let roleProfileId: string | null = null;
  if (user.role === Role.STUDENT && user.student) {
    roleStatus = user.student.status;
    roleProfileId = user.student.id;
  } else if ((user.role === Role.TUTOR || user.role === Role.TRAINER) && user.tutor) {
    roleStatus = user.tutor.status;
    roleProfileId = user.tutor.id;
  }
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    status: user.status,
    firstName: user.profile?.firstName ?? null,
    lastName: user.profile?.lastName ?? null,
    lastLogin: user.lastLogin?.toISOString() ?? null,
    roleStatus,
    roleProfileId,
  };
}

export type SignInBlock = 'locked' | 'not-active' | 'not-enrolled';

/**
 * Why an account may not hold a session, or null when it may. A student account exists from the
 * moment someone applies, but can only sign in once admission is accepted and a student record
 * exists.
 */
export function signInBlock(user: {
  role: Role;
  status: UserStatus;
  student?: { id: string } | null;
}): SignInBlock | null {
  if (user.status === UserStatus.LOCKED) return 'locked';
  if (user.status !== UserStatus.ACTIVE) return 'not-active';
  if (user.role === Role.STUDENT && !user.student) return 'not-enrolled';
  return null;
}
