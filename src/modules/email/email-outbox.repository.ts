import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { EmailOutboxStatus } from '../../generated/prisma/enums';

@Injectable()
export class EmailOutboxRepository extends PrismaRepository {
  insert(data: {
    id: string;
    templateKey: string;
    toEmail: string;
    subject: string;
    userId?: string | null;
    payloadEnc: string;
    queuedAt: Date;
  }) {
    return this.db.emailOutbox.create({ data, select: { id: true } });
  }

  /** Inserts unless a row with this id exists. Returns whether it was written. */
  async insertOnce(data: {
    id: string;
    templateKey: string;
    toEmail: string;
    subject: string;
    userId?: string | null;
    payloadEnc: string;
    queuedAt: Date;
  }): Promise<boolean> {
    const made = await this.db.emailOutbox.createMany({ data: [data], skipDuplicates: true });
    return made.count === 1;
  }

  /** Which of these ids are already in the outbox, whatever became of them. */
  async existing(ids: readonly string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await this.db.emailOutbox.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  findById(id: string) {
    return this.db.emailOutbox.findUnique({ where: { id } });
  }

  /** Claim a message for sending; returns false if it is already sent or being sent elsewhere. */
  async claim(id: string, staleBefore: Date): Promise<boolean> {
    const { count } = await this.db.emailOutbox.updateMany({
      where: {
        id,
        OR: [
          { status: EmailOutboxStatus.QUEUED },
          { status: EmailOutboxStatus.SENDING, updatedAt: { lt: staleBefore } },
        ],
      },
      data: { status: EmailOutboxStatus.SENDING, attempts: { increment: 1 } },
    });
    return count === 1;
  }

  markSent(id: string, providerMessageId: string, at: Date) {
    return this.db.emailOutbox.update({
      where: { id },
      data: {
        status: EmailOutboxStatus.SENT,
        providerMessageId,
        sentAt: at,
        payloadEnc: null,
        lastError: null,
      },
    });
  }

  markFailed(id: string, error: string) {
    return this.db.emailOutbox.update({
      where: { id },
      data: { status: EmailOutboxStatus.FAILED, lastError: error.slice(0, 500), payloadEnc: null },
    });
  }

  release(id: string, error: string) {
    return this.db.emailOutbox.update({
      where: { id },
      data: { status: EmailOutboxStatus.QUEUED, lastError: error.slice(0, 500) },
    });
  }

  /** Messages committed but never dispatched (process died between commit and enqueue). */
  findStuck(queuedBefore: Date, sendingBefore: Date, limit: number) {
    return this.db.emailOutbox.findMany({
      where: {
        OR: [
          { status: EmailOutboxStatus.QUEUED, queuedAt: { lt: queuedBefore } },
          { status: EmailOutboxStatus.SENDING, updatedAt: { lt: sendingBefore } },
        ],
      },
      select: { id: true },
      orderBy: { queuedAt: 'asc' },
      take: limit,
    });
  }
}
