import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import Redis from 'ioredis';
import { randomToken, sha256Hex } from '../../common/utils/crypto.util';
import { newId } from '../../common/utils/id.util';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import type { AuthConfig } from '../../config';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { REDIS } from '../../core/redis/redis.constants';
import { signInBlock } from './account-state';

const AUTH_CACHE_TTL_SECONDS = 30;
/** A page left while its tokens renew never sees the new ones, so the old token works a little longer. */
const ROTATION_GRACE_MS = 30_000;
const authKey = (sid: string) => `auth:sid:${sid}`;

const sessionUser = {
  select: {
    id: true,
    email: true,
    role: true,
    status: true,
    student: { select: { id: true } },
  },
} as const;

export interface IssuedSession {
  sessionId: string;
  refreshToken: string;
  absoluteExpiresAt: Date;
  idleExpiresAt: Date;
}

export type RotateResult =
  | { ok: true; session: IssuedSession; userId: string }
  | { ok: false; reason: 'unknown' | 'expired' | 'reuse' | 'revoked' | 'inactive' };

/**
 * Refresh-token sessions with rotation and reuse detection. Access tokens carry the session id;
 * `validateAccess` re-checks it (cached 30 s) so deactivation and sign-out take effect quickly.
 */
@Injectable()
export class SessionService extends PrismaRepository {
  private readonly logger = new Logger(SessionService.name);
  private readonly auth: AuthConfig;

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(REDIS) private readonly redis: Redis,
    config: ConfigService,
  ) {
    super(txHost);
    this.auth = config.getOrThrow<AuthConfig>('auth');
  }

  async create(
    userId: string,
    meta: { userAgent?: string; ipHash?: string },
    familyId: string = newId(),
    absoluteExpiresAt?: Date,
    rotatedFromId?: string,
  ): Promise<IssuedSession> {
    const now = this.clock.now();
    const refreshToken = randomToken(32);
    const session: IssuedSession = {
      sessionId: newId(),
      refreshToken,
      idleExpiresAt: new Date(now.getTime() + this.auth.refreshIdleHours * 3_600_000),
      absoluteExpiresAt:
        absoluteExpiresAt ?? new Date(now.getTime() + this.auth.refreshAbsoluteDays * 86_400_000),
    };
    if (session.idleExpiresAt > session.absoluteExpiresAt)
      session.idleExpiresAt = session.absoluteExpiresAt;
    await this.db.authSession.create({
      data: {
        id: session.sessionId,
        userId,
        familyId,
        refreshTokenHash: sha256Hex(refreshToken),
        rotatedFromId: rotatedFromId ?? null,
        idleExpiresAt: session.idleExpiresAt,
        absoluteExpiresAt: session.absoluteExpiresAt,
        userAgent: meta.userAgent?.slice(0, 300) ?? null,
        ipHash: meta.ipHash ?? null,
      },
    });
    return session;
  }

  @Transactional()
  async rotate(
    refreshToken: string,
    meta: { userAgent?: string; ipHash?: string },
  ): Promise<RotateResult> {
    const hash = sha256Hex(refreshToken);
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM auth_sessions WHERE refresh_token_hash = ${hash} FOR UPDATE`;
    if (!rows.length) return { ok: false, reason: 'unknown' };
    const current = await this.db.authSession.findUniqueOrThrow({
      where: { id: rows[0].id },
      include: { user: sessionUser },
    });
    const now = this.clock.now();
    if (current.revokedAt) {
      if (current.revokedReason !== 'rotated') return { ok: false, reason: 'revoked' };
      if (now.getTime() - current.revokedAt.getTime() > ROTATION_GRACE_MS) {
        // A rotated token came back: assume theft and end the whole family (reuse detection).
        await this.revokeFamily(current.familyId, 'reuse');
        this.logger.warn(
          { userId: current.userId },
          'Refresh token reuse detected; family revoked',
        );
        return { ok: false, reason: 'reuse' };
      }
      // Signing out, a new password or deactivation ends every session of the family.
      const live = await this.db.authSession.count({
        where: { familyId: current.familyId, revokedAt: null },
      });
      if (!live) return { ok: false, reason: 'revoked' };
    }
    if (current.idleExpiresAt <= now || current.absoluteExpiresAt <= now) {
      await this.revoke(current.id, 'expired');
      return { ok: false, reason: 'expired' };
    }
    if (signInBlock(current.user)) {
      await this.revoke(current.id, 'deactivated');
      return { ok: false, reason: 'inactive' };
    }
    await this.revoke(current.id, 'rotated');
    const session = await this.create(
      current.userId,
      meta,
      current.familyId,
      current.absoluteExpiresAt,
      current.id,
    );
    return { ok: true, session, userId: current.userId };
  }

  async revoke(sessionId: string, reason: string): Promise<void> {
    await this.db.authSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: this.clock.now(), revokedReason: reason },
    });
    await this.forget([sessionId]);
  }

  async revokeFamily(familyId: string, reason: string): Promise<void> {
    const sessions = await this.db.authSession.findMany({
      where: { familyId },
      select: { id: true },
    });
    await this.db.authSession.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: this.clock.now(), revokedReason: reason },
    });
    await this.forget(sessions.map((s) => s.id));
  }

  /** Signing out: the session, and any other that renewing the same sign-in left behind. */
  async revokeSignIn(sessionId: string, reason: string): Promise<void> {
    const session = await this.db.authSession.findUnique({
      where: { id: sessionId },
      select: { familyId: true },
    });
    if (session) await this.revokeFamily(session.familyId, reason);
  }

  async revokeAllForUser(userId: string, reason: string, exceptId?: string): Promise<void> {
    const where = { userId, revokedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) };
    const sessions = await this.db.authSession.findMany({ where, select: { id: true } });
    await this.db.authSession.updateMany({
      where,
      data: { revokedAt: this.clock.now(), revokedReason: reason },
    });
    await this.forget(sessions.map((s) => s.id));
  }

  /** Session and user still valid? Cached 30 s per session id. */
  async validateAccess(sessionId: string, userId: string): Promise<AuthenticatedUser | null> {
    try {
      const cached = await this.redis.get(authKey(sessionId));
      if (cached) {
        const value = JSON.parse(cached) as AuthenticatedUser | { invalid: true };
        if ('invalid' in value) return null;
        return value.id === userId ? value : null;
      }
    } catch (err) {
      this.logger.warn({ err }, 'Auth cache read failed');
    }
    const session = await this.db.authSession.findUnique({
      where: { id: sessionId },
      include: { user: sessionUser },
    });
    const now = this.clock.now();
    const valid =
      session &&
      session.userId === userId &&
      !session.revokedAt &&
      session.absoluteExpiresAt > now &&
      !signInBlock(session.user);
    const value: AuthenticatedUser | { invalid: true } = valid
      ? { id: session.user.id, email: session.user.email, role: session.user.role, sessionId }
      : { invalid: true };
    try {
      await this.redis.set(authKey(sessionId), JSON.stringify(value), 'EX', AUTH_CACHE_TTL_SECONDS);
    } catch (err) {
      this.logger.warn({ err }, 'Auth cache write failed');
    }
    return 'invalid' in value ? null : value;
  }

  private async forget(sessionIds: string[]): Promise<void> {
    if (!sessionIds.length) return;
    try {
      await this.redis.del(...sessionIds.map(authKey));
    } catch (err) {
      this.logger.warn({ err }, 'Auth cache eviction failed');
    }
  }
}
