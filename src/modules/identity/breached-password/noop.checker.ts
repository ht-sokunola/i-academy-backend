import type { BreachedPasswordChecker } from './breached-password.checker';

/** Used when `PASSWORD_BREACH_CHECK=off` (tests, air-gapped environments). */
export class NoopBreachedPasswordChecker implements BreachedPasswordChecker {
  isBreached(): Promise<boolean | null> {
    return Promise.resolve(false);
  }
}
