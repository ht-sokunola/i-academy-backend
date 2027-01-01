import { Inject, Injectable } from '@nestjs/common';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import Redis from 'ioredis';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import { randomToken, sha256Hex } from '../../common/utils/crypto.util';
import { RateLimiterService } from '../../core/cache/rate-limiter.service';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { REDIS } from '../../core/redis/redis.constants';
import { AccountMailer } from '../identity/account-mailer.service';

/** Short, because the link opens an application without asking anything else. */
const LINK_TTL_MINUTES = 30;
/** Emails one address can be sent from the public applicant routes, all of them together. */
const EMAILS_PER_HOUR = 5;

/** What is kept for a link. The token itself is never stored, only its digest (the key). */
interface StoredLink {
  applicationId: string;
  email: string;
  expiresAt: number;
}

const linkKey = (rawToken: string) => `applicant-link:${sha256Hex(rawToken)}`;

const linkInvalid = () =>
  DomainError.badRequest(
    ErrorCode.LINK_INVALID,
    'This link has expired or has already been used. Ask for a new one.',
  );

/**
 * The emailed way into an application, beside typing its id and email (decision 15).
 *
 * These tokens are not rows of `application_nonce_tokens`: such a row must name a cohort and a
 * form (an application may have neither), cannot name an application, and is accepted by the
 * routes that file a new one. They live in Redis instead, which expires them by itself and
 * hands each out once (`GETDEL`). Losing Redis loses only links nobody has opened yet.
 */
@Injectable()
export class ApplicantLinkService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly mailer: AccountMailer,
    private readonly rateLimiter: RateLimiterService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  /** Counts one email towards an address's hourly allowance. False once it is used up. */
  async mayEmail(email: string): Promise<boolean> {
    return (await this.rateLimiter.hit(`applicant-mail:${sha256Hex(email)}`, EMAILS_PER_HOUR, 3600))
      .allowed;
  }

  /** Emails a link to the address's latest application. Says nothing when there is none. */
  async request(email: string): Promise<void> {
    if (!(await this.mayEmail(email))) return;
    // Compared with lower() rather than Prisma's case-insensitive match, which is ILIKE: there
    // `_` and `%`, both legal in an address, would match somebody else's.
    const [latest] = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM applications WHERE lower(applicant_email) = ${email}
      ORDER BY submitted_at DESC, id DESC LIMIT 1`;
    if (latest) await this.send(latest.id, 'requested');
  }

  /** `already-applied` answers someone who tried to apply again, by email only. */
  async send(applicationId: string, reason: 'requested' | 'already-applied'): Promise<void> {
    const application = await this.db.application.findUniqueOrThrow({
      where: { id: applicationId },
      select: {
        id: true,
        applicantEmail: true,
        firstName: true,
        cohort: { select: { name: true } },
      },
    });
    const token = randomToken(32);
    const stored: StoredLink = {
      applicationId: application.id,
      email: application.applicantEmail.toLowerCase(),
      expiresAt: this.clock.now().getTime() + LINK_TTL_MINUTES * 60_000,
    };
    await this.redis.set(linkKey(token), JSON.stringify(stored), 'EX', LINK_TTL_MINUTES * 60);
    const emailId = await this.mailer.queueApplicantLink(
      { email: application.applicantEmail, firstName: application.firstName },
      { token, minutes: LINK_TTL_MINUTES, reason, cohortName: application.cohort?.name },
    );
    await this.mailer.dispatch([emailId]);
  }

  /**
   * Uses a link up and returns what the applicant would otherwise have typed. The application's
   * email is its key on every applicant route, so this grants what the email check grants and
   * nothing more.
   */
  async open(rawToken: string): Promise<{ applicationId: string; applicantEmail: string }> {
    const value = await this.redis.getdel(linkKey(rawToken));
    if (!value) throw linkInvalid();
    const link = JSON.parse(value) as StoredLink;
    if (link.expiresAt <= this.clock.now().getTime()) throw linkInvalid();
    const application = await this.db.application.findUnique({
      where: { id: link.applicationId },
      select: { id: true, applicantEmail: true },
    });
    // Sent to an address the application no longer has: that inbox is not the applicant's.
    if (application?.applicantEmail.toLowerCase() !== link.email) throw linkInvalid();
    return { applicationId: application.id, applicantEmail: link.email };
  }
}
