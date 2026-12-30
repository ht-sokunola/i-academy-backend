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
import { AccountMailer } from '../identity/account-mailer.service';
import { PasswordHasher } from '../identity/password-hasher.service';
import { PasswordPolicyService } from '../identity/password-policy.service';
import { UserAccountRepository } from '../identity/user-account.repository';

export interface ApplicationLink {
  formId: string;
  cohortId: string;
  rawToken: string;
  expiresAt: Date;
}

const nonceInvalid = () =>
  DomainError.badRequest(ErrorCode.LINK_INVALID, 'Verification link is invalid or has expired.');

/**
 * First step of applying: an email and password create a pending account, and a one-time link
 * to the cohort's application form is emailed to that address.
 */
@Injectable()
export class ApplicantRegistrationService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly users: UserAccountRepository,
    private readonly hasher: PasswordHasher,
    private readonly passwordPolicy: PasswordPolicyService,
    private readonly mailer: AccountMailer,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  async register(email: string, password: string): Promise<ApplicationLink> {
    const now = this.clock.now();
    const cohort = await this.db.cohort.findFirst({
      where: { acceptingApplications: true, status: CohortStatus.ACTIVE },
    });
    if (!cohort) {
      throw DomainError.badRequest(
        ErrorCode.APPLICATIONS_CLOSED,
        'No cohort is accepting applications at the moment.',
      );
    }
    if (cohort.applicationStartAt && now < cohort.applicationStartAt) {
      throw DomainError.badRequest(
        ErrorCode.APPLICATIONS_CLOSED,
        'Applications for the current cohort have not opened yet.',
      );
    }
    if (cohort.applicationEndAt && now > cohort.applicationEndAt) {
      throw DomainError.badRequest(
        ErrorCode.APPLICATIONS_CLOSED,
        'Applications for the current cohort have closed.',
      );
    }
    if (!cohort.applicationFormId) {
      throw DomainError.badRequest(
        ErrorCode.APPLICATIONS_CLOSED,
        'The current cohort has no application form yet.',
      );
    }

    const existing = await this.users.findByEmail(email);
    let passwordHash: string | null = null;
    if (existing) {
      const applied = await this.db.application.count({
        where: {
          applicantEmail: { equals: email, mode: 'insensitive' },
          cohortId: cohort.id,
          status: {
            notIn: [ApplicationStatus.REJECTED, ApplicationStatus.ADMISSION_REJECTED],
          },
        },
      });
      if (applied > 0) {
        throw DomainError.conflict(
          ErrorCode.ALREADY_APPLIED,
          'You have already applied to this cohort. Check your email for your application status.',
        );
      }
    } else {
      // Network call and slow hash stay outside the transaction.
      await this.passwordPolicy.assertAcceptable(password);
      passwordHash = await this.hasher.hash(password);
    }

    const { link, emailId } = await this.createLink(
      email,
      passwordHash,
      cohort.id,
      cohort.applicationFormId,
    );
    await this.mailer.dispatch([emailId]);
    return link;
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
    newPasswordHash: string | null,
    cohortId: string,
    formId: string,
  ): Promise<{ link: ApplicationLink; emailId: string }> {
    const user =
      (await this.users.findByEmail(email)) ??
      (await this.users.create({
        email,
        // Present whenever the account is new; an account created meanwhile keeps its own.
        passwordHash: newPasswordHash ?? '!no-password',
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
