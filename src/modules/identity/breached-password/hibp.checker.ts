import { Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { BreachedPasswordChecker } from './breached-password.checker';

export interface HibpOptions {
  /** Base URL of the range API; overridable for a corporate proxy or a self-hosted mirror. */
  baseUrl: string;
  timeoutMs: number;
  /** Minimum breach count that rejects a password (1 = any appearance). */
  threshold: number;
}

/**
 * Have I Been Pwned "Pwned Passwords" range API with k-anonymity: only the first five hex
 * characters of the SHA-1 hash leave the process, and `Add-Padding` hides the true response size.
 * The password and its full hash are never sent or logged.
 */
export class HibpPasswordChecker implements BreachedPasswordChecker {
  private readonly logger = new Logger(HibpPasswordChecker.name);

  constructor(
    private readonly options: HibpOptions,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async isBreached(password: string): Promise<boolean | null> {
    const sha1 = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
    const prefix = sha1.slice(0, 5);
    const suffix = sha1.slice(5);
    try {
      const res = await this.fetchFn(`${this.options.baseUrl.replace(/\/$/, '')}/range/${prefix}`, {
        headers: { 'Add-Padding': 'true', 'User-Agent': 'i-academy-backend' },
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
      if (!res.ok) throw new Error(`HIBP HTTP ${res.status}`);
      const body = await res.text();
      for (const line of body.split('\n')) {
        const [candidate, count] = line.trim().split(':');
        if (candidate === suffix) return Number(count) >= this.options.threshold;
      }
      return false;
    } catch (err) {
      this.logger.warn({ err }, 'Breached-password check unavailable; skipping (fail-open)');
      return null;
    }
  }
}
