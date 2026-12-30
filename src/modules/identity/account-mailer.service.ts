import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig, AuthConfig } from '../../config';
import { EmailOutbox } from '../email/email-outbox.service';

interface Recipient {
  id: string;
  email: string;
  firstName?: string | null;
}

const greetingName = (r: Recipient): string => r.firstName?.trim() || 'there';

/** Queues the account emails (invitation, password reset, account locked, complete your application). */
@Injectable()
export class AccountMailer {
  private readonly webBaseUrl: string;
  private readonly auth: AuthConfig;

  constructor(
    private readonly outbox: EmailOutbox,
    config: ConfigService,
  ) {
    this.webBaseUrl = config.getOrThrow<AppConfig>('app').webBaseUrl;
    this.auth = config.getOrThrow<AuthConfig>('auth');
  }

  get resetTtlMs(): number {
    return this.auth.resetTtlMinutes * 60_000;
  }

  get setupTtlMs(): number {
    return this.auth.setupTtlHours * 3_600_000;
  }

  get applicationLinkTtlMs(): number {
    return this.auth.applicationLinkTtlHours * 3_600_000;
  }

  resetUrl(token: string): string {
    return `${this.webBaseUrl}/reset-password?token=${encodeURIComponent(token)}`;
  }

  queuePasswordReset(user: Recipient, token: string): Promise<string> {
    const minutes = this.auth.resetTtlMinutes;
    return this.outbox.enqueue({
      template: 'password-reset',
      to: user.email,
      userId: user.id,
      subject: 'Password Reset - Heirs Tech Academy',
      data: {
        Name: greetingName(user),
        Email: user.email,
        PasswordResetUrl: this.resetUrl(token),
        // The template reads "… expires in {{ .LinkExpirationHours }} hour(s)".
        LinkExpirationHours: String(Math.max(1, Math.round(minutes / 60))),
      },
    });
  }

  /** The "set up your account" email: a one-time link to choose a password. */
  queueInvitation(user: Recipient, token: string): Promise<string> {
    return this.outbox.enqueue({
      template: 'user-invitation',
      to: user.email,
      userId: user.id,
      subject: 'Set Up Your Heirs Tech Academy Account',
      data: {
        Name: user.firstName?.trim() || user.email,
        Email: user.email,
        SetupUrl: this.resetUrl(token),
      },
    });
  }

  queueAccountLocked(user: Recipient): Promise<string> {
    return this.outbox.enqueue({
      template: 'account-locked',
      to: user.email,
      userId: user.id,
      subject: 'Account Locked - Heirs Tech Academy',
      data: { Name: greetingName(user), Email: user.email },
    });
  }

  queueCompleteApplication(
    user: Recipient,
    link: { formId: string; cohortId: string; token: string },
  ): Promise<string> {
    const url = new URL(`${this.webBaseUrl}/apply/${link.formId}`);
    url.searchParams.set('nonceToken', link.token);
    url.searchParams.set('cohortId', link.cohortId);
    return this.outbox.enqueue({
      template: 'complete-application',
      to: user.email,
      userId: user.id,
      subject: 'Complete Your Heirs Tech Academy Application',
      data: {
        Name: user.firstName?.trim() || 'There',
        Email: user.email,
        ApplicationFormUrl: url.toString(),
      },
    });
  }

  dispatch(ids: string[]): Promise<void> {
    return this.outbox.dispatch(ids);
  }
}
