import { Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import type { EmailSender, RenderedEmail } from '../email.types';
import { PermanentEmailError } from '../email.types';

/**
 * SMTP adapter — works with SES, SendGrid, Postmark and Mailgun SMTP endpoints, and with
 * Mailpit locally, so the provider is a configuration change.
 */
export class SmtpEmailSender implements EmailSender {
  private readonly logger = new Logger(SmtpEmailSender.name);
  private readonly transport: nodemailer.Transporter;

  constructor(smtpUrl: string) {
    // Pooling and limits are set on the URL, e.g. smtps://user:pass@host:465?pool=true&maxConnections=5
    this.transport = nodemailer.createTransport(smtpUrl);
  }

  async send(message: {
    idempotencyKey: string;
    to: string;
    from: string;
    replyTo?: string;
    email: RenderedEmail;
  }): Promise<string> {
    try {
      const info = (await this.transport.sendMail({
        from: message.from,
        to: message.to,
        replyTo: message.replyTo || undefined,
        subject: message.email.subject,
        html: message.email.html,
        text: message.email.text,
        attachments: message.email.attachments,
        messageId: `<${message.idempotencyKey}@i-academy>`,
        headers: { 'X-Entity-Ref-ID': message.idempotencyKey },
      })) as { messageId: string };
      return info.messageId;
    } catch (err) {
      const { responseCode: code, code: kind } = err as { responseCode?: number; code?: string };
      // A refused sign-in (535) says our settings are wrong, not the message: keep it and retry.
      if (kind !== 'EAUTH' && code && code >= 500 && code < 600 && code !== 554 && code !== 552) {
        // 5xx SMTP replies are permanent rejections (bad mailbox, policy), except a few transient ones.
        throw new PermanentEmailError(`SMTP ${code}`);
      }
      this.logger.warn({ code }, 'Transient SMTP failure');
      throw err;
    }
  }
}
