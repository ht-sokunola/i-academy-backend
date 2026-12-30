import type { EmailSender, RenderedEmail } from '../email.types';

export interface SentEmail {
  idempotencyKey: string;
  to: string;
  email: RenderedEmail;
}

/**
 * Test double honouring the same contract as the real adapters:
 * returns a provider id and is idempotent per key.
 */
export class MemoryEmailSender implements EmailSender {
  readonly sent: SentEmail[] = [];

  send(message: { idempotencyKey: string; to: string; email: RenderedEmail }): Promise<string> {
    if (!this.sent.some((s) => s.idempotencyKey === message.idempotencyKey)) {
      this.sent.push({
        idempotencyKey: message.idempotencyKey,
        to: message.to,
        email: message.email,
      });
    }
    return Promise.resolve(`mem-${message.idempotencyKey}`);
  }

  clear(): void {
    this.sent.length = 0;
  }
}
