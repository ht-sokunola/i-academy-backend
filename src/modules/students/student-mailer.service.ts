import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { escapeHtml } from '../../common/utils/html.util';
import { type PortalLinks, portalLinks } from '../../common/utils/portal-links';
import type { AppConfig, EmailConfig } from '../../config';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { wholeMonths } from '../applications/application-mailer.service';
import { EmailOutbox } from '../email/email-outbox.service';
import { AccountMailer } from '../identity/account-mailer.service';
import { NO_PASSWORD } from '../identity/password-hasher.service';
import { PasswordTokenService } from '../identity/password-token.service';

const plural = (count: number, word: string) => `${count} ${count === 1 ? word : `${word}s`}`;

/**
 * The one email the students module sends: the welcome, when a student becomes enrolled.
 *
 * It is transactional (it carries the student number and how to sign in), so it does not ask
 * `NotificationPolicy`; it belongs with `application.onboarding` there. It is written once per
 * student, by key, however they came to be enrolled and however often: enrolled from the
 * onboarding screens, enrolled by hand, or withdrawn and enrolled again.
 */
@Injectable()
export class StudentMailer extends PrismaRepository {
  private readonly links: PortalLinks;
  private readonly timeZone: string;

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly outbox: EmailOutbox,
    private readonly tokens: PasswordTokenService,
    private readonly accounts: AccountMailer,
    config: ConfigService,
  ) {
    super(txHost);
    this.links = portalLinks(config.getOrThrow<AppConfig>('app').webBaseUrl);
    this.timeZone = config.getOrThrow<EmailConfig>('email').timezone;
  }

  dispatch(ids: readonly string[]): Promise<void> {
    return this.outbox.dispatch(ids);
  }

  /** Returns the outbox id to dispatch after commit, or null when this student was already welcomed. */
  async queueEnrolled(studentId: string): Promise<string | null> {
    const student = await this.db.student.findUnique({
      where: { id: studentId },
      select: {
        studentNumber: true,
        user: {
          select: {
            id: true,
            email: true,
            passwordHash: true,
            profile: { select: { firstName: true } },
          },
        },
        cohort: { select: { name: true, startDate: true, endDate: true } },
        track: { select: { name: true } },
      },
    });
    if (!student) return null;
    const key = `student-enrolled:${studentId}`;
    // Checked before a link is made: making one retires the link they already hold.
    if ((await this.outbox.alreadyWritten([key])).size) return null;
    const { cohort, track, user } = student;
    // Only what the record really has: a student added by hand may have no cohort or track.
    const details: [string, string][] = [['Student number', student.studentNumber]];
    if (track) details.push(['Track', track.name]);
    if (cohort) {
      details.push(['Cohort', cohort.name]);
      details.push(['Start date', this.date(cohort.startDate)]);
      details.push(['End date', this.date(cohort.endDate)]);
      const months = wholeMonths(cohort.startDate, cohort.endDate);
      if (months >= 1) details.push(['Duration', plural(months, 'month')]);
    }
    const access = await this.access(user);
    return this.outbox.enqueueOnce(key, {
      template: 'onboarding-complete',
      to: user.email,
      userId: user.id,
      subject: 'Welcome to Heirs Tech Academy - You Are Enrolled',
      data: {
        Name: user.profile?.firstName?.trim() || 'there',
        Email: user.email,
        ActionUrl: access.url,
        ActionLabel: access.label,
        AccessStep: access.step,
      },
      // Built here from escaped values, so it goes into the email as it is.
      html: {
        EnrolmentDetails: details
          .map(([label, value]) => `<li>${escapeHtml(label)}: ${escapeHtml(value)}</li>`)
          .join('\n'),
      },
    });
  }

  /**
   * How this student gets in. Applicants register without a password (decision 45), so the
   * welcome is where they choose one: the link goes to their address only, and only now, when
   * the account it opens can be used.
   */
  private async access(user: { id: string; passwordHash: string }) {
    if (user.passwordHash !== NO_PASSWORD) {
      return {
        url: this.links.signIn(),
        label: 'Sign In to the Portal',
        step: 'Sign in to the Heirs Tech Academy portal with the button below, using',
      };
    }
    const ttlMs = this.accounts.setupTtlMs;
    const token = await this.tokens.issue(user.id, ttlMs);
    const hours = plural(Math.round(ttlMs / 3_600_000), 'hour');
    return {
      url: this.links.resetPassword(token),
      label: 'Set Your Password',
      step: `Choose your password with the button below. The link works for ${hours}; after that, use "Forgot password" on the sign-in page. Then sign in to the Heirs Tech Academy portal using`,
    };
  }

  private date(value: Date): string {
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: this.timeZone,
    }).format(value);
  }
}
