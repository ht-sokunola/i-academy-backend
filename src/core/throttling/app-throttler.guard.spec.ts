import { Role } from '../../generated/prisma/enums';
import { AppThrottlerGuard } from './app-throttler.guard';

/** The guard's own tracker, without the throttler module around it. */
const trackerFor = (req: Record<string, unknown>): Promise<string> => {
  const guard = Object.create(AppThrottlerGuard.prototype) as {
    getTracker(req: Record<string, unknown>): Promise<string>;
  };
  return guard.getTracker(req);
};
const signedIn = (sessionId: string) => ({
  ip: '203.0.113.9',
  user: { id: 'user-1', role: Role.STUDENT, sessionId },
});

describe('AppThrottlerGuard', () => {
  it('counts every session of one account against the same allowance', async () => {
    const first = await trackerFor(signedIn('session-a'));
    const afterSigningInAgain = await trackerFor(signedIn('session-b'));
    expect(afterSigningInAgain).toBe(first);
    expect(first).toBe('user:user-1');
  });

  it('counts a visitor who is not signed in by their address', async () => {
    expect(await trackerFor({ ip: '203.0.113.9' })).toBe('ip:203.0.113.9');
  });
});
