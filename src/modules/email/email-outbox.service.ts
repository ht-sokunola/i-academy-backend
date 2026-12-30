import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { SecretBox } from '../../common/utils/crypto.util';
import { newId } from '../../common/utils/id.util';
import type { SecurityConfig } from '../../config';
import { CLOCK, Clock } from '../../core/clock/clock';
import { EMAIL_DISPATCH_QUEUE, JOB_SEND_EMAIL } from '../../core/queue/queue.constants';
import { EmailOutboxRepository } from './email-outbox.repository';
import type { EmailPayload, EmailTemplateKey, StoredAttachment } from './email.types';

export interface OutboxMessage {
  template: EmailTemplateKey;
  to: string;
  subject: string;
  userId?: string | null;
  data: Record<string, string>;
  html?: Record<string, string>;
  attachments?: StoredAttachment[];
  /** The admin's bulk message this email belongs to, so its delivery is counted there. */
  messageId?: string;
}

export const SEND_JOB_OPTIONS = {
  attempts: 8,
  backoff: { type: 'exponential', delay: 10_000 },
} as const;

/**
 * Transactional outbox: `enqueue` writes the message in the caller's transaction; `dispatch`
 * hands committed ids to BullMQ. The worker's sweeper re-dispatches anything that was committed
 * but never enqueued, so a crash between the two never loses an email.
 */
@Injectable()
export class EmailOutbox {
  private readonly logger = new Logger(EmailOutbox.name);
  private readonly box: SecretBox;

  constructor(
    private readonly repo: EmailOutboxRepository,
    @InjectQueue(EMAIL_DISPATCH_QUEUE) private readonly queue: Queue,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService,
  ) {
    const security = config.getOrThrow<SecurityConfig>('security');
    this.box = new SecretBox(security.encryptionKey, security.previousEncryptionKeys);
  }

  async enqueue(message: OutboxMessage): Promise<string> {
    const id = newId();
    const payload: EmailPayload = {
      data: message.data,
      html: message.html,
      attachments: message.attachments,
    };
    await this.repo.insert({
      id,
      templateKey: message.template,
      toEmail: message.to,
      subject: message.subject.slice(0, 200),
      userId: message.userId ?? null,
      messageId: message.messageId ?? null,
      payloadEnc: this.box.seal(JSON.stringify(payload)),
      queuedAt: this.clock.now(),
    });
    return id;
  }

  /** Call after commit. Failures are logged, not thrown: the sweeper is the safety net. */
  async dispatch(ids: readonly string[]): Promise<void> {
    if (!ids.length) return;
    try {
      await this.queue.addBulk(
        ids.map((id) => ({
          name: JOB_SEND_EMAIL,
          data: { id },
          opts: { ...SEND_JOB_OPTIONS, jobId: id },
        })),
      );
    } catch (err) {
      this.logger.error(
        { err, count: ids.length },
        'Enqueue failed; the outbox sweeper will retry',
      );
    }
  }

  /** Enqueue one message outside a transaction and hand it to the worker straight away. */
  async send(message: OutboxMessage): Promise<string> {
    const id = await this.enqueue(message);
    await this.dispatch([id]);
    return id;
  }

  openPayload(sealed: string): EmailPayload {
    return JSON.parse(this.box.open(sealed)) as EmailPayload;
  }
}
