import type { ClsStore } from 'nestjs-cls';
import type { Role } from '../../generated/prisma/enums';

/** Per-request context, read by audit and logging without request-scoped providers. */
export interface RequestContextStore extends ClsStore {
  ip?: string;
  userAgent?: string;
  actor?: { id: string; role: Role; sessionId: string };
}

export const CTX_IP = 'ip';
export const CTX_USER_AGENT = 'userAgent';
export const CTX_ACTOR = 'actor';
