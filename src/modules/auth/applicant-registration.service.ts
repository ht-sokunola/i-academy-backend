import { Inject, Injectable } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import { randomToken, sha256Hex } from '../../common/utils/crypto.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { ApplicationStatus, CohortStatus, Role, UserStatus } from '../../generated/prisma/enums';
import { applicationsCloseAt } from '../cohorts/cohort-dates';
import { AccountMailer } from '../identity/account-mailer.service';
import { NO_PASSWORD } from '../identity/password-hasher.service';
import { UserAccountRepository } from '../identity/user-account.repository';
import { ApplicantLinkService } from './applicant-link.service';

export interface ApplicationLink {
  formId: string;
  cohortId: string;
  rawToken: string;
  expiresAt: Date;
}

const nonceInvalid = () =>
  DomainError.badRequest(ErrorCode.LINK_INVALID, 'Verification link is invalid or has expired.');

/**
 * First step of applying: an email creates a pending account, and a one-time link to the
 * cohort's application form is emailed to that address. No password is taken here: whoever types
 * an address has not shown it is theirs (decision 45). It is chosen from the welcome email.
 */
@Injectable()
export class ApplicantRegistrationService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly users: UserAccountRepository,
    private readonly mailer: AccountMailer,
    private readonly applicantLinks: ApplicantLinkService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  /**
   * Returns null when no application link went out: the address has applied to this cohort
   * already, or has had its emails for this hour. The caller must not say which (or that it
   * happened at all): the answer would tell a stranger who has applied. Someone who has
   * applied is told so by email, with a link to their application.
   */
  async register(email: string): Promise<ApplicationLink | null> {
    const now = this.clock.now();
    const cohort = await this.openCohort(now);
    if (!cohort.applicationFormId) {
      throw DomainError.badRequest(
        ErrorCode.APPLICATIONS_CLOSED,
        'The current cohort has no application form yet.',
      );
    }

    if (!(await this.applicantLinks.mayEmail(email))) return null;

    const [applied] = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM applications
      WHERE lower(applicant_email) = ${email} AND cohort_id = ${cohort.id}::uuid
        AND status::text NOT IN (${ApplicationStatus.REJECTED}, ${ApplicationStatus.ADMISSION_REJECTED})
      ORDER BY submitted_at DESC, id DESC LIMIT 1`;
    if (applied) {
      await this.applicantLinks.send(applied.id, 'already-applied');
      return null;
    }

    const { link, emailId } = await this.createLink(email, cohort.id, cohort.applicationFormId);
    await this.mailer.dispatch([emailId]);
    return link;
  }

  /**
   * The cohort people can apply to now: the running one or the next. Their windows never overlap,
   * but one that has just closed stays switched on until the next sweep.
   */
  private async openCohort(now: Date) {
    const cohorts = await this.db.cohort.findMany({
      where: {
        acceptingApplications: true,
        status: { in: [CohortStatus.ACTIVE, CohortStatus.UPCOMING] },
      },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    });
    const notClosed = cohorts.filter(
      (c) => !c.applicationEndAt || now < applicationsCloseAt(c.applicationEndAt),
    );
    const open = notClosed.find((c) => !c.applicationStartAt || now >= c.applicationStartAt);
    if (open) return open;
    throw DomainError.badRequest(
      ErrorCode.APPLICATIONS_CLOSED,
      !cohorts.length
        ? 'No cohort is accepting applications at the moment.'
        : notClosed.length
          ? 'Applications for the next cohort have not opened yet.'
          : 'Applications for the current cohort have closed.',
    );
  }

  /** Who a link belongs to, without using it up. */
  async verify(rawToken: string) {
    const nonce = await this.db.applicationNonceToken.findFirst({
      where: { token: sha256Hex(rawToken), usedAt: null, expiresAt: { gt: this.clock.now() } },
      include: { user: { select: { id: true, email: true } } },
    });
    if (!nonce) throw nonceInvalid();
    return {
      email: nonce.user.email,
      userId: nonce.user.id,
      cohortId: nonce.cohortId,
      formId: nonce.formId,
    };
  }

  /** Marks a link used once the application is in. Only one caller wins. */
  async consume(rawToken: string): Promise<void> {
    const now = this.clock.now();
    const { count } = await this.db.applicationNonceToken.updateMany({
      where: { token: sha256Hex(rawToken), usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (count !== 1) throw nonceInvalid();
  }

  @Transactional()
  private async createLink(
    email: string,
    cohortId: string,
    formId: string,
  ): Promise<{ link: ApplicationLink; emailId: string }> {
    const user =
      (await this.users.findByEmail(email)) ??
      (await this.users.create({
        email,
        passwordHash: NO_PASSWORD,
        role: Role.STUDENT,
        status: UserStatus.PENDING,
      }));
    const rawToken = randomToken(32);
    const expiresAt = new Date(this.clock.now().getTime() + this.mailer.applicationLinkTtlMs);
    await this.db.applicationNonceToken.create({
      data: { userId: user.id, token: sha256Hex(rawToken), cohortId, formId, expiresAt },
    });
    const emailId = await this.mailer.queueCompleteApplication(
      { id: user.id, email: user.email, firstName: user.profile?.firstName },
      { formId, cohortId, token: rawToken },
    );
    return { link: { formId, cohortId, rawToken, expiresAt }, emailId };
  }
}
