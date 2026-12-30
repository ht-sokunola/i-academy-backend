import { Inject, Injectable } from '@nestjs/common';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { randomToken, sha256Hex } from '../../common/utils/crypto.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';

/**
 * One-time links that let someone set a password: "forgot password" and the account set-up link
 * sent to invited staff and tutors. 256-bit random, stored as SHA-256, single use. Uses the
 * portal's `password_reset_tokens` table, so links issued by the old API keep working.
 */
@Injectable()
export class PasswordTokenService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  /** Issuing a new link retires the user's earlier unused ones. */
  async issue(userId: string, ttlMs: number): Promise<string> {
    const now = this.clock.now();
    await this.db.passwordResetToken.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: now },
    });
    const raw = randomToken(32);
    await this.db.passwordResetToken.create({
      data: { userId, token: sha256Hex(raw), expiresAt: new Date(now.getTime() + ttlMs) },
    });
    return raw;
  }

  /** Look up a usable token without consuming it. */
  peek(raw: string) {
    return this.db.passwordResetToken.findFirst({
      where: { token: sha256Hex(raw), usedAt: null, expiresAt: { gt: this.clock.now() } },
      select: { userId: true },
    });
  }

  /**
   * Consume atomically: the conditional update succeeds for exactly one caller.
   * Returns the user id, or null when the link is unknown, used or expired.
   */
  async consume(raw: string): Promise<string | null> {
    const now = this.clock.now();
    const token = sha256Hex(raw);
    const { count } = await this.db.passwordResetToken.updateMany({
      where: { token, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (count !== 1) return null;
    const row = await this.db.passwordResetToken.findUnique({
      where: { token },
      select: { userId: true },
    });
    return row?.userId ?? null;
  }

  async revokeAll(userId: string): Promise<void> {
    await this.db.passwordResetToken.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: this.clock.now() },
    });
  }
}
