import { Logger } from '@nestjs/common';
import type { EmailSender, RenderedEmail } from '../email.types';

/** Development adapter: logs metadata only (never addresses or bodies). */
export class LogEmailSender implements EmailSender {
  private readonly logger = new Logger('EmailLog');

  send(message: { idempotencyKey: string; email: RenderedEmail }): Promise<string> {
    this.logger.log(
      { id: message.idempotencyKey, subject: message.email.subject },
      'Email (log transport)',
    );
    return Promise.resolve(`log-${message.idempotencyKey}`);
  }
}
