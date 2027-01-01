import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import { compare as bcryptCompare } from 'bcryptjs';

/** Stored when an account has no password yet; it can never verify. */
export const NO_PASSWORD = '!no-password';

const BCRYPT_HASH = /^\$2[aby]\$\d{2}\$/;

/**
 * argon2id with OWASP's minimum profile (m = 19 MiB, t = 2, p = 1). Accounts created by the old
 * portal API carry bcrypt hashes: those still verify, and `needsRehash` tells the caller to
 * replace the hash after a successful sign-in.
 */
@Injectable()
export class PasswordHasher {
  private readonly options = {
    type: argon2.argon2id as 2,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
    raw: false as const,
  };
  private dummy: Promise<string> | null = null;

  hash(password: string): Promise<string> {
    return argon2.hash(password, this.options);
  }

  async verify(hash: string | null | undefined, password: string): Promise<boolean> {
    if (hash && BCRYPT_HASH.test(hash)) {
      try {
        return await bcryptCompare(password, hash);
      } catch {
        return false;
      }
    }
    // Always spend the same work so response time doesn't reveal whether the account exists.
    this.dummy ??= argon2.hash('timing-equaliser-not-a-password', this.options);
    const usable = Boolean(hash) && hash!.startsWith('$argon2');
    const target = usable ? hash! : await this.dummy;
    try {
      const ok = await argon2.verify(target, password);
      return usable && ok;
    } catch {
      return false;
    }
  }

  needsRehash(hash: string): boolean {
    return !hash.startsWith('$argon2id$');
  }
}
