import type { Role } from '../../generated/prisma/enums';

/** What the JWT guard attaches to `request.user` after re-checking the user row and session. */
export interface AuthenticatedUser {
  id: string;
  email: string;
  role: Role;
  sessionId: string;
}
