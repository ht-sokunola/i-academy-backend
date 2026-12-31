import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Transactional } from '@nestjs-cls/transactional';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import { hmacHex, sha256Hex } from '../../common/utils/crypto.util';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import type { AuthConfig, SecurityConfig } from '../../config';
import { RateLimiterService } from '../../core/cache/rate-limiter.service';
import { CLOCK, Clock } from '../../core/clock/clock';
import { UserStatus } from '../../generated/prisma/enums';
import { AccountMailer } from '../identity/account-mailer.service';
import { AuthUser, signInBlock, toAuthUser } from '../identity/account-state';
import { PasswordHasher } from '../identity/password-hasher.service';
import { PasswordPolicyService } from '../identity/password-policy.service';
import { PasswordTokenService } from '../identity/password-token.service';
import { IssuedSession, SessionService } from '../identity/session.service';
import { UserAccount, UserAccountRepository } from '../identity/user-account.repository';
import { GoogleIdTokenVerifier } from './google-id-token.verifier';
import { MicrosoftIdTokenVerifier } from './microsoft-id-token.verifier';
import type { AccessTokenClaims } from './jwt-payload';

export interface ClientMeta {
  ip?: string;
  userAgent?: string;
}

export interface TokenPair {
  token: string;
  refreshToken: string;
  tokenExpiresIn: number;
  refreshTokenExpiresIn: number;
}

export interface LoginResult extends TokenPair {
  user: AuthUser;
}

const LOCKED_MESSAGE =
  'Your account has been locked after too many failed sign-in attempts. Reset your password to regain access.';

const invalidCredentials = (message = 'Email or password is incorrect.') =>
  new DomainError(ErrorCode.INVALID_CREDENTIALS, message, HttpStatus.UNAUTHORIZED);
const accountLocked = () =>
  new DomainError(ErrorCode.ACCOUNT_LOCKED, LOCKED_MESSAGE, HttpStatus.LOCKED);
const linkInvalid = () =>
  DomainError.badRequest(
    ErrorCode.LINK_INVALID,
    "This link doesn't work. It may have expired or already been used.",
  );

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly auth: AuthConfig;
  private readonly pepper: string;

  constructor(
    private readonly users: UserAccountRepository,
    private readonly hasher: PasswordHasher,
    private readonly passwordPolicy: PasswordPolicyService,
    private readonly sessions: SessionService,
    private readonly tokens: PasswordTokenService,
    private readonly mailer: AccountMailer,
    private readonly jwt: JwtService,
    private readonly google: GoogleIdTokenVerifier,
    private readonly microsoft: MicrosoftIdTokenVerifier,
    private readonly rateLimiter: RateLimiterService,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService,
  ) {
    this.auth = config.getOrThrow<AuthConfig>('auth');
    this.pepper = config.getOrThrow<SecurityConfig>('security').hashPepper;
  }

  async login(email: string, password: string, meta: ClientMeta): Promise<LoginResult> {
    const limit = await this.rateLimiter.hit(
      `login:${this.ipHash(meta.ip)}:${sha256Hex(email)}`,
      10,
      60,
    );
    if (!limit.allowed) {
      throw DomainError.tooMany(
        ErrorCode.RATE_LIMITED,
        'Too many sign-in attempts. Wait a minute and try again.',
        limit.retryAfterSeconds,
      );
    }
    const user = await this.users.findByEmail(email);
    if (user?.status === UserStatus.LOCKED) throw accountLocked();

    const passwordOk = await this.hasher.verify(user?.passwordHash, password);
    if (!user || !passwordOk) {
      // Only an active account counts failures; otherwise a pending applicant could be locked
      // and then "unlocked" into an active account by a password reset.
      if (user?.status === UserStatus.ACTIVE) await this.recordFailure(user);
      throw invalidCredentials();
    }
    this.assertMaySignIn(user);

    const now = this.clock.now();
    await this.users.update(user.id, {
      failedLoginAttempts: 0,
      lockedAt: null,
      lastLogin: now,
      // Hashes from the old API are bcrypt; move them to argon2id now that we hold the password.
      ...(this.hasher.needsRehash(user.passwordHash)
        ? { passwordHash: await this.hasher.hash(password) }
        : {}),
    });
    const session = await this.createSession(user.id, meta);
    return { ...(await this.tokenPair(user, session)), user: toAuthUser(user) };
  }

  async googleLogin(idToken: string, meta: ClientMeta): Promise<LoginResult> {
    const email = await this.google.verify(idToken);
    return this.federatedLogin([email], 'Google', meta);
  }

  async microsoftLogin(idToken: string, meta: ClientMeta): Promise<LoginResult> {
    const emails = await this.microsoft.verify(idToken);
    return this.federatedLogin(emails, 'Microsoft', meta);
  }

  /** Signs in the existing account behind an address the identity provider vouched for. */
  private async federatedLogin(
    emails: string[],
    provider: 'Google' | 'Microsoft',
    meta: ClientMeta,
  ): Promise<LoginResult> {
    let user: Awaited<ReturnType<UserAccountRepository['findByEmail']>> = null;
    for (const email of emails) {
      user = await this.users.findByEmail(email);
      if (user) break;
    }
    if (!user) {
      throw DomainError.notFound(
        `No account found for this ${provider} email. Please contact your administrator.`,
      );
    }
    if (user.status === UserStatus.LOCKED) throw accountLocked();
    this.assertMaySignIn(user);
    await this.users.update(user.id, { lastLogin: this.clock.now() });
    const session = await this.createSession(user.id, meta);
    return { ...(await this.tokenPair(user, session)), user: toAuthUser(user) };
  }

  async refresh(refreshToken: string, meta: ClientMeta): Promise<TokenPair> {
    const result = await this.sessions.rotate(refreshToken, {
      userAgent: meta.userAgent,
      ipHash: this.ipHash(meta.ip),
    });
    if (!result.ok) throw DomainError.unauthenticated('Your session has ended. Sign in again.');
    const user = await this.users.findById(result.userId);
    if (!user) throw DomainError.unauthenticated();
    return this.tokenPair(user, result.session);
  }

  async logout(user: AuthenticatedUser): Promise<void> {
    await this.sessions.revoke(user.sessionId, 'logout');
  }

  async me(current: AuthenticatedUser): Promise<AuthUser> {
    const user = await this.users.findById(current.id);
    if (!user) throw DomainError.unauthenticated();
    return toAuthUser(user);
  }

  /** Always succeeds from the caller's point of view, so it never reveals whether an email exists. */
  async forgotPassword(email: string): Promise<void> {
    const limit = await this.rateLimiter.hit(`forgot:${sha256Hex(email)}`, 3, 3600);
    if (!limit.allowed) return;
    const user = await this.users.findByEmail(email);
    if (!user) return;
    const id = await this.issueReset(user);
    await this.mailer.dispatch([id]);
  }

  async resetPassword(raw: string, password: string): Promise<void> {
    // Cheap pre-check so an invalid or used link fails before the outbound breached-password
    // call (the endpoint is anonymous and must not become a free HIBP proxy).
    if (!(await this.tokens.peek(raw))) throw linkInvalid();
    await this.passwordPolicy.assertAcceptable(password);
    const hash = await this.hasher.hash(password);
    await this.applyReset(raw, hash);
  }

  // ─── transactions ───

  @Transactional()
  private async issueReset(user: UserAccount): Promise<string> {
    const raw = await this.tokens.issue(user.id, this.mailer.resetTtlMs);
    return this.mailer.queuePasswordReset(
      { id: user.id, email: user.email, firstName: user.profile?.firstName },
      raw,
    );
  }

  /** Consume the link, set the password, end every session and clear the lockout. */
  @Transactional()
  private async applyReset(raw: string, passwordHash: string): Promise<void> {
    const userId = await this.tokens.consume(raw);
    if (!userId) throw linkInvalid();
    const user = await this.users.findById(userId);
    if (!user) throw linkInvalid();
    await this.users.update(userId, {
      passwordHash,
      failedLoginAttempts: 0,
      lockedAt: null,
      ...(user.status === UserStatus.LOCKED ? { status: UserStatus.ACTIVE } : {}),
    });
    await this.users.markTutorJoined(userId);
    await this.sessions.revokeAllForUser(userId, 'password_reset');
  }

  @Transactional()
  private async lock(user: UserAccount): Promise<string> {
    await this.users.update(user.id, { status: UserStatus.LOCKED, lockedAt: this.clock.now() });
    await this.sessions.revokeAllForUser(user.id, 'locked');
    return this.mailer.queueAccountLocked({
      id: user.id,
      email: user.email,
      firstName: user.profile?.firstName,
    });
  }

  // ─── helpers ───

  private async recordFailure(user: UserAccount): Promise<never> {
    const failures = await this.users.incrementFailedAttempts(user.id);
    if (failures >= this.auth.maxFailedLogins) {
      const emailId = await this.lock(user);
      await this.mailer.dispatch([emailId]);
      this.logger.warn({ userId: user.id }, 'Account locked after repeated failed sign-ins');
      throw accountLocked();
    }
    const remaining = this.auth.maxFailedLogins - failures;
    if (remaining <= 2) {
      throw invalidCredentials(
        `Email or password is incorrect. You have ${remaining} ${remaining === 1 ? 'attempt' : 'attempts'} left before your account is locked.`,
      );
    }
    throw invalidCredentials();
  }

  private assertMaySignIn(user: UserAccount): void {
    const block = signInBlock(user);
    if (!block) return;
    if (block === 'locked') throw accountLocked();
    throw new DomainError(
      ErrorCode.ACCOUNT_NOT_ACTIVE,
      block === 'not-enrolled'
        ? 'Your account is not yet active. You can sign in once you have accepted admission and completed onboarding.'
        : user.status === UserStatus.PENDING
          ? 'Your account is not yet active. You can sign in once your application is fully approved.'
          : 'Your account is inactive. Please contact an administrator.',
      HttpStatus.FORBIDDEN,
    );
  }

  private createSession(userId: string, meta: ClientMeta): Promise<IssuedSession> {
    return this.sessions.create(userId, {
      userAgent: meta.userAgent,
      ipHash: this.ipHash(meta.ip),
    });
  }

  private async tokenPair(
    user: { id: string; role: AccessTokenClaims['role'] },
    session: IssuedSession,
  ): Promise<TokenPair> {
    const claims: AccessTokenClaims = { sub: user.id, role: user.role, sid: session.sessionId };
    return {
      token: await this.jwt.signAsync(claims),
      refreshToken: session.refreshToken,
      tokenExpiresIn: this.auth.accessTokenTtlSeconds,
      refreshTokenExpiresIn: Math.max(
        0,
        Math.floor((session.idleExpiresAt.getTime() - this.clock.now().getTime()) / 1000),
      ),
    };
  }

  private ipHash(ip?: string): string | undefined {
    return ip ? hmacHex(this.pepper, ip) : undefined;
  }
}
