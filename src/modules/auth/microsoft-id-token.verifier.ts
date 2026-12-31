import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthConfig } from '../../config';
import { JwksKeys } from './jwks-keys';

const LOGIN_HOST = 'https://login.microsoftonline.com';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Port so tests can replace Microsoft with a stub. */
export abstract class MicrosoftIdTokenVerifier {
  /**
   * Returns the addresses a verified Microsoft ID token names, most specific first, or throws.
   * The caller signs in the first one that has an account.
   */
  abstract verify(idToken: string): Promise<string[]>;
}

/**
 * Verifies a Microsoft Entra ID token against the keys of one directory (tenant).
 *
 * Only tokens from the configured tenant are accepted. In a multi-tenant app the `email`
 * claim is whatever the other tenant's administrator typed, so trusting it would let anyone
 * with their own tenant sign in as any user here.
 */
@Injectable()
export class MicrosoftJwksIdTokenVerifier extends MicrosoftIdTokenVerifier {
  private readonly logger = new Logger(MicrosoftJwksIdTokenVerifier.name);
  private readonly clientId: string;
  private readonly tenantId: string;
  private readonly keys: JwksKeys;

  constructor(
    private readonly jwt: JwtService,
    config: ConfigService,
  ) {
    super();
    const auth = config.getOrThrow<AuthConfig>('auth');
    this.clientId = auth.microsoftClientId;
    this.tenantId = auth.microsoftTenantId.toLowerCase();
    this.keys = new JwksKeys(`${LOGIN_HOST}/${this.tenantId}/discovery/v2.0/keys`, 'Microsoft');
  }

  async verify(idToken: string): Promise<string[]> {
    if (!this.clientId || !this.tenantId) {
      throw new DomainError(
        ErrorCode.SERVICE_UNAVAILABLE,
        'Microsoft sign-in is not set up.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    let claims: { email?: unknown; preferred_username?: unknown; tid?: unknown };
    try {
      const publicKey = await this.keys.keyFor(idToken);
      claims = await this.jwt.verifyAsync(idToken, {
        publicKey,
        algorithms: ['RS256'],
        issuer: `${LOGIN_HOST}/${this.tenantId}/v2.0`,
        audience: this.clientId,
      });
      if (typeof claims.tid !== 'string' || claims.tid.toLowerCase() !== this.tenantId) {
        throw new Error('Token is from another tenant');
      }
    } catch (err) {
      this.logger.warn({ err }, 'Microsoft ID token rejected');
      throw DomainError.unauthenticated(
        'Microsoft sign-in could not be verified. Please try again.',
      );
    }
    const emails = [claims.email, claims.preferred_username]
      .filter((value): value is string => typeof value === 'string' && EMAIL.test(value))
      .map((value) => value.toLowerCase());
    if (emails.length === 0) {
      throw DomainError.unauthenticated('Your Microsoft account has no email address.');
    }
    return [...new Set(emails)];
  }
}
