import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ClsService } from 'nestjs-cls';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { DomainError } from '../../common/errors/domain.error';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import type { AuthConfig } from '../../config';
import { CTX_ACTOR, RequestContextStore } from '../../core/context/request-context';
import { SessionService } from '../identity/session.service';
import { JwtKeysService } from './jwt-keys.service';
import type { AccessTokenClaims } from './jwt-payload';

/**
 * Verifies the ES256 signature, issuer and audience, then re-checks the session and user row
 * (cached 30 s) so a deactivated or signed-out user is rejected promptly.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService,
    private readonly sessions: SessionService,
    private readonly cls: ClsService<RequestContextStore>,
    keys: JwtKeysService,
  ) {
    const auth = config.getOrThrow<AuthConfig>('auth');
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      // Pick the verification key by the token's `kid`, so a rotated-out key keeps working
      // until its tokens expire; unknown ids are rejected.
      secretOrKeyProvider: (
        _req: unknown,
        rawJwt: string,
        done: (err: unknown, key?: string) => void,
      ) => {
        const key = keys.verificationKeyFor(readKid(rawJwt));
        if (key) done(null, key);
        else done(DomainError.unauthenticated('Your session has ended. Sign in again.'));
      },
      algorithms: ['ES256'],
      issuer: auth.issuer,
      audience: auth.audience,
      ignoreExpiration: false,
    });
  }

  async validate(claims: AccessTokenClaims): Promise<AuthenticatedUser> {
    const user = await this.sessions.validateAccess(claims.sid, claims.sub);
    if (!user) throw DomainError.unauthenticated('Your session has ended. Sign in again.');
    if (this.cls.isActive())
      this.cls.set(CTX_ACTOR, { id: user.id, role: user.role, sessionId: user.sessionId });
    return user;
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
