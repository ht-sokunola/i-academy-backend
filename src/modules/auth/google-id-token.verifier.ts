import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createPublicKey, type JsonWebKey } from 'node:crypto';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthConfig } from '../../config';

const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS: [string, ...string[]] = [
  'https://accounts.google.com',
  'accounts.google.com',
];
const KEY_CACHE_MS = 60 * 60_000;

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
  private keys = new Map<string, string>();
  private keysFetchedAt = 0;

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
      const publicKey = await this.keyFor(readKid(idToken));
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

  private async keyFor(kid: string | undefined): Promise<string> {
    if (!kid) throw new Error('Token has no key id');
    if (!this.keys.has(kid) || Date.now() - this.keysFetchedAt > KEY_CACHE_MS) {
      const res = await fetch(GOOGLE_CERTS_URL, { signal: AbortSignal.timeout(5_000) });
      if (!res.ok) throw new Error(`Google certs HTTP ${res.status}`);
      const body = (await res.json()) as { keys: (JsonWebKey & { kid: string })[] };
      this.keys = new Map(
        body.keys.map((jwk) => [
          jwk.kid,
          createPublicKey({ key: jwk, format: 'jwk' }).export({ format: 'pem', type: 'spki' }),
        ]),
      ) as Map<string, string>;
      this.keysFetchedAt = Date.now();
    }
    const key = this.keys.get(kid);
    if (!key) throw new Error('Unknown Google key id');
    return key;
  }
}

function readKid(rawJwt: string): string | undefined {
  try {
    const header = JSON.parse(Buffer.from(rawJwt.split('.')[0], 'base64url').toString('utf8')) as {
      kid?: unknown;
    };
    return typeof header.kid === 'string' ? header.kid : undefined;
  } catch {
    return undefined;
  }
}
