/** Port for the breached-password check. */
export interface BreachedPasswordChecker {
  /**
   * Resolves `true` when the password appears in a known breach corpus, `false` when it does not,
   * and `null` when the check could not run (callers fail open: the password rule
   * still applies).
   */
  isBreached(password: string): Promise<boolean | null>;
}

export const BREACHED_PASSWORD_CHECKER = Symbol('BREACHED_PASSWORD_CHECKER');
