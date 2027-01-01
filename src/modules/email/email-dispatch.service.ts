import { Inject, Injectable, Logger } from '@nestjs/common';
import { Transactional } from '@nestjs-cls/transactional';
import { ConfigService } from '@nestjs/config';
import type { EmailConfig } from '../../config';
import { CLOCK, Clock } from '../../core/clock/clock';
import { ObjectStorage } from '../../core/storage/object-storage';
import { EmailOutbox } from './email-outbox.service';
import { EmailOutboxRepository } from './email-outbox.repository';
import { EmailRenderer, supportEmail } from './email-renderer.service';
import {
  EMAIL_SENDER,
  EmailSender,
  EmailTemplateKey,
  PermanentEmailError,
  type StoredAttachment,
} from './email.types';

const STALE_SENDING_MS = 10 * 60_000;

export type DispatchResult = 'sent' | 'skipped' | 'failed';

/**
 * Sends one outbox message (runs in the worker). Idempotent: a message is claimed with a
 * conditional update, and the provider gets the message id as idempotency key.
 */
@Injectable()
export class EmailDispatchService {
  private readonly logger = new Logger(EmailDispatchService.name);
  private readonly email: EmailConfig;

  constructor(
    private readonly repo: EmailOutboxRepository,
    private readonly outbox: EmailOutbox,
    private readonly renderer: EmailRenderer,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly storage: ObjectStorage,
    config: ConfigService,
  ) {
    this.email = config.getOrThrow<EmailConfig>('email');
  }

  /**
   * @param finalAttempt when true a transient failure is recorded as FAILED instead of retried.
   * Transient failures are re-thrown so BullMQ retries with backoff.
   */
  async dispatch(id: string, finalAttempt = false): Promise<DispatchResult> {
    const claimed = await this.repo.claim(id, new Date(Date.now() - STALE_SENDING_MS));
    if (!claimed) return 'skipped';
    const message = await this.repo.findById(id);
    if (!message?.payloadEnc) {
      await this.repo.markFailed(id, 'Missing payload');
      return 'failed';
    }
    let attachments: StoredAttachment[] = [];
    try {
      const payload = this.outbox.openPayload(message.payloadEnc);
      attachments = payload.attachments ?? [];
      const rendered = this.renderer.render(
        message.templateKey as EmailTemplateKey,
        message.subject,
        payload,
        { SupportEmail: supportEmail(this.email) },
      );
      if (attachments.length) {
        rendered.attachments = await Promise.all(
          attachments.map(async (file) => ({
            filename: file.filename,
            contentType: file.contentType,
            content: await this.storage.get(file.key),
          })),
        );
      }
      const providerId = await this.sender.send({
        idempotencyKey: message.id,
        to: message.toEmail,
        from: this.email.from,
        replyTo: this.email.replyTo,
        email: rendered,
      });
      await this.settle(id, message.messageId, attachments, providerId);
      return 'sent';
    } catch (err) {
      // A refused connection to a name with two addresses has an empty message and only a code.
      const reason =
        err instanceof Error
          ? err.message || (err as NodeJS.ErrnoException).code || err.name
          : String(err);
      if (err instanceof PermanentEmailError || finalAttempt) {
        this.logger.warn({ id, template: message.templateKey, reason }, 'Email failed permanently');
        await this.settle(id, message.messageId, attachments, null, reason);
        return 'failed';
      }
      await this.repo.release(id, reason);
      throw err;
    }
  }

  /** Records the outcome, and for a bulk message counts it; its files go once all are in. */
  private async settle(
    id: string,
    messageId: string | null,
    attachments: StoredAttachment[],
    providerId: string | null,
    reason = '',
  ): Promise<void> {
    const finished = await this.record(id, messageId, providerId, reason);
    if (finished) await Promise.all(attachments.map((file) => this.storage.delete(file.key)));
  }

  /** One transaction, so a bulk message's counts never drift from its emails. */
  @Transactional()
  private async record(
    id: string,
    messageId: string | null,
    providerId: string | null,
    reason: string,
  ): Promise<boolean> {
    const now = this.clock.now();
    if (providerId) await this.repo.markSent(id, providerId, now);
    else await this.repo.markFailed(id, reason);
    return messageId ? this.repo.recordBulkResult(messageId, providerId !== null, now) : false;
  }
}
