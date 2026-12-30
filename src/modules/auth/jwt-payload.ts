import type { Role } from '../../generated/prisma/enums';

/** Access-token claims. No email or other personal data. */
export interface AccessTokenClaims {
  sub: string;
  role: Role;
  sid: string;
}
