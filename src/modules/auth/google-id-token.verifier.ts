import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthConfig } from '../../config';
import { JwksKeys } from './jwks-keys';

const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS: [string, ...string[]] = [
  'https://accounts.google.com',
  'accounts.google.com',
];

/** Port so tests can replace Google with a stub. */
export abstract class GoogleIdTokenVerifier {
  /** Returns the verified email of a Google ID token, or throws. */
  abstract verify(idToken: string): Promise<string>;
}

/**
 * Verifies a Google OpenID Connect ID token against Google's published keys. Identity comes
 * only from the signed token, never from the request body.
 */
@Injectable()
export class GoogleJwksIdTokenVerifier extends GoogleIdTokenVerifier {
  private readonly logger = new Logger(GoogleJwksIdTokenVerifier.name);
  private readonly clientId: string;
  private readonly keys = new JwksKeys(GOOGLE_CERTS_URL, 'Google');

  constructor(
    private readonly jwt: JwtService,
    config: ConfigService,
  ) {
    super();
    this.clientId = config.getOrThrow<AuthConfig>('auth').googleClientId;
  }

  async verify(idToken: string): Promise<string> {
    if (!this.clientId) {
      throw new DomainError(
        ErrorCode.SERVICE_UNAVAILABLE,
        'Google sign-in is not set up.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    let claims: { email?: unknown; email_verified?: unknown };
    try {
      const publicKey = await this.keys.keyFor(idToken);
      claims = await this.jwt.verifyAsync(idToken, {
        publicKey,
        algorithms: ['RS256'],
        issuer: GOOGLE_ISSUERS,
        audience: this.clientId,
      });
    } catch (err) {
      this.logger.warn({ err }, 'Google ID token rejected');
      throw DomainError.unauthenticated('Google sign-in could not be verified. Please try again.');
    }
    if (typeof claims.email !== 'string' || claims.email_verified !== true) {
      throw DomainError.unauthenticated('Your Google account email is not verified.');
    }
    return claims.email;
  }
}
