import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { portalLinks, type PortalLinks } from '../../common/utils/portal-links';
import type { AppConfig, AuthConfig } from '../../config';
import { EmailOutbox } from '../email/email-outbox.service';

interface Recipient {
  id: string;
  email: string;
  firstName?: string | null;
}

const plural = (count: number, word: string) => `${count} ${count === 1 ? word : `${word}s`}`;

const greetingName = (r: Recipient): string => r.firstName?.trim() || 'there';

/** Queues the account emails (invitation, password reset, account locked, complete your application). */
@Injectable()
export class AccountMailer {
  private readonly links: PortalLinks;
  private readonly auth: AuthConfig;

  constructor(
    private readonly outbox: EmailOutbox,
    config: ConfigService,
  ) {
    this.links = portalLinks(config.getOrThrow<AppConfig>('app').webBaseUrl);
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
    return this.links.resetPassword(token);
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
        LinkLifetime: plural(this.auth.setupTtlHours, 'hour'),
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

  queuePasswordChanged(user: Recipient): Promise<string> {
    return this.outbox.enqueue({
      template: 'password-changed',
      to: user.email,
      userId: user.id,
      subject: 'Your password was changed - Heirs Tech Academy',
      data: { Name: greetingName(user), Email: user.email },
    });
  }

  queueCompleteApplication(
    user: Recipient,
    link: { formId: string; cohortId: string; token: string },
  ): Promise<string> {
    return this.outbox.enqueue({
      template: 'complete-application',
      to: user.email,
      userId: user.id,
      subject: 'Complete Your Heirs Tech Academy Application',
      data: {
        Name: user.firstName?.trim() || 'There',
        Email: user.email,
        ApplicationFormUrl: this.links.applicationForm(link.formId, link),
        LinkLifetime: plural(this.auth.applicationLinkTtlHours, 'hour'),
      },
    });
  }

  /** A one-time link to an application: asked for, or sent to someone applying a second time. */
  queueApplicantLink(
    applicant: { email: string; firstName: string },
    link: {
      token: string;
      minutes: number;
      reason: 'requested' | 'already-applied';
      cohortName?: string;
    },
  ): Promise<string> {
    const again = link.reason === 'already-applied';
    return this.outbox.enqueue({
      template: 'applicant-link',
      to: applicant.email,
      subject: again
        ? 'You Have Already Applied - Heirs Tech Academy'
        : 'Open Your Heirs Tech Academy Application',
      data: {
        Name: applicant.firstName.trim() || 'there',
        Email: applicant.email,
        Intro: again
          ? `You have already applied${link.cohortName ? ` to ${link.cohortName}` : ''}, so there is no need to apply again.`
          : 'You asked for a link to open your application.',
        ApplicationUrl: this.links.applicantLink(link.token),
        LinkLifetime: plural(link.minutes, 'minute'),
      },
    });
  }

  dispatch(ids: string[]): Promise<void> {
    return this.outbox.dispatch(ids);
  }
}
