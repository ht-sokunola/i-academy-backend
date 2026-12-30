import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';

/** Throttle signed-in users per session (offices share one IP), everyone else per IP. */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected override getTracker(req: Record<string, unknown>): Promise<string> {
    const user = req.user as AuthenticatedUser | undefined;
    return Promise.resolve(user ? `user:${user.sessionId}` : `ip:${String(req.ip)}`);
  }
}
