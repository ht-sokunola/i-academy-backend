import { Inject, Injectable } from '@nestjs/common';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { ConfigService } from '@nestjs/config';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { sortedBy, type SortOrder } from '../../common/dto/sorting.dto';
import { pagination } from '../../common/dto/pagination.dto';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { newId } from '../../common/utils/id.util';
import { portalLinks, type PortalLinks } from '../../common/utils/portal-links';
import type { AppConfig } from '../../config';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { CertificateStatus, Role, StudentStatus } from '../../generated/prisma/enums';
import { EmailOutbox } from '../email/email-outbox.service';
import {
  certificateSerial,
  formatCertificateCode,
  newCertificateCode,
  normalizeCertificateCode,
} from './certificate-codes';
import { printedDate, renderCertificatePdf } from './certificate-pdf';
import {
  type BulkIssueCertificatesDto,
  type BulkIssueResultDto,
  type CertificateCandidateDto,
  type CertificateCandidatesDto,
  type CertificateDto,
  DEFAULT_CERTIFICATE_TITLE,
  type IssueCertificateDto,
  type ListCertificatesQueryDto,
  type SkippedCandidateDto,
  type SkipReason,
  type VerifiedCertificateDto,
} from './certificates.dto';

const NAME = { select: { firstName: true, lastName: true } } as const;
const certificateInclude = {
  student: { select: { studentNumber: true, userId: true } },
  issuedBy: { select: { profile: NAME } },
  revokedBy: { select: { profile: NAME } },
} satisfies Prisma.CertificateInclude;
type CertificateRow = Prisma.CertificateGetPayload<{ include: typeof certificateInclude }>;

const candidateSelect = {
  id: true,
  studentNumber: true,
  status: true,
  cohortId: true,
  trackId: true,
  user: { select: { id: true, email: true, profile: NAME } },
  cohort: { select: { name: true } },
  track: { select: { name: true } },
} satisfies Prisma.StudentSelect;
type Candidate = Prisma.StudentGetPayload<{ select: typeof candidateSelect }>;

const fullName = (profile?: { firstName: string; lastName: string } | null) =>
  [profile?.firstName, profile?.lastName]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');

const SKIP_MESSAGES: Record<SkipReason, string> = {
  NOT_GRADUATED: 'Not marked as graduated.',
  ALREADY_CERTIFIED: 'Already holds a certificate for this cohort and track.',
  NO_NAME: 'Has no name on their profile to print.',
};

const notFound = () => DomainError.notFound('Certificate not found');
const isTeacher = (user: AuthenticatedUser) =>
  user.role === Role.TRAINER || user.role === Role.TUTOR;
/** Certificates on a track this user teaches. */
const taughtBy = (userId: string): Prisma.CertificateWhereInput => ({
  track: { tutors: { some: { tutor: { userId } } } },
});

const SORT: Record<
  NonNullable<ListCertificatesQueryDto['sort']>,
  (order: SortOrder) => Prisma.CertificateOrderByWithRelationInput
> = {
  recipientName: (recipientName) => ({ recipientName }),
  trackName: (trackName) => ({ trackName }),
  cohortName: (cohortName) => ({ cohortName }),
  serial: (serial) => ({ serial }),
  issuedAt: (issuedAt) => ({ issuedAt }),
  status: (status) => ({ status }),
};

@Injectable()
export class CertificatesService extends PrismaRepository {
  private readonly links: PortalLinks;

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly outbox: EmailOutbox,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService,
  ) {
    super(txHost);
    this.links = portalLinks(config.getOrThrow<AppConfig>('app').webBaseUrl);
  }

  /** The portal's public page for a code. Printed on the certificate and sent in the email. */
  verifyUrl(code: string): string {
    return this.links.verifyCertificate(code);
  }

  // ── Reading ────────────────────────────────────────────────────────────────

  /** Admins see every certificate; trainers and tutors those on tracks they teach. */
  async list(query: ListCertificatesQueryDto, user: AuthenticatedUser) {
    const scope = ADMIN_ROLES.includes(user.role) ? {} : taughtBy(user.id);
    const placed: Prisma.CertificateWhereInput = {
      AND: [scope],
      ...(query.cohortId ? { cohortId: query.cohortId } : {}),
      ...(query.trackId ? { trackId: query.trackId } : {}),
      ...(query.studentId ? { studentId: query.studentId } : {}),
    };
    const search = query.search;
    const matching: Prisma.CertificateWhereInput = {
      ...placed,
      ...(query.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              { recipientName: { contains: search, mode: 'insensitive' } },
              { serial: { contains: search, mode: 'insensitive' } },
              { student: { studentNumber: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [rows, total, counts] = await Promise.all([
      this.db.certificate.findMany({
        where: matching,
        include: certificateInclude,
        orderBy: sortedBy(query, SORT, [{ issuedAt: 'desc' }, { id: 'desc' }]),
        skip: query.skip,
        take: query.limit,
      }),
      this.db.certificate.count({ where: matching }),
      // How many are at each status, whatever status the list is filtered to.
      this.db.certificate.groupBy({ by: ['status'], where: placed, _count: { _all: true } }),
    ]);
    const stats: Record<CertificateStatus, number> = { ISSUED: 0, REVOKED: 0 };
    for (const row of counts) stats[row.status] = row._count._all;
    return {
      certificates: rows.map((row) => this.present(row, true)),
      pagination: pagination(query, total),
      stats,
    };
  }

  async get(id: string, user: AuthenticatedUser): Promise<CertificateDto> {
    const { row, staff } = await this.open(id, user);
    return this.present(row, staff);
  }

  /** Revoked ones are included, marked as such, so a holder is never left guessing. */
  async mine(user: AuthenticatedUser): Promise<CertificateDto[]> {
    const rows = await this.db.certificate.findMany({
      where: { student: { userId: user.id } },
      include: certificateInclude,
      orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => this.present(row, false));
  }

  /**
   * What a verifier may know: the facts printed on the paper and whether it still stands.
   * Nothing that reaches the person (no email, phone, student number or ids), and not the
   * reason for a revocation. An unknown code and a malformed one get the same answer.
   */
  async verify(input: string): Promise<VerifiedCertificateDto> {
    const code = normalizeCertificateCode(input);
    const row = code
      ? await this.db.certificate.findUnique({
          where: { code },
          select: {
            status: true,
            serial: true,
            title: true,
            recipientName: true,
            trackName: true,
            cohortName: true,
            issuedAt: true,
            revokedAt: true,
          },
        })
      : null;
    if (!row) throw DomainError.notFound('No certificate matches this code.');
    return {
      ...row,
      issuedAt: row.issuedAt.toISOString(),
      revokedAt: row.revokedAt?.toISOString() ?? null,
    };
  }

  async pdf(id: string, user: AuthenticatedUser): Promise<{ filename: string; content: Buffer }> {
    const { row } = await this.open(id, user);
    if (row.status === CertificateStatus.REVOKED) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        'This certificate has been revoked, so it can no longer be downloaded.',
      );
    }
    const content = await renderCertificatePdf({
      title: row.title,
      recipientName: row.recipientName,
      trackName: row.trackName,
      cohortName: row.cohortName,
      serial: row.serial,
      code: row.code,
      issuedAt: row.issuedAt,
      verifyUrl: this.verifyUrl(row.code),
    });
    return { filename: `${row.serial}.pdf`, content };
  }

  /**
   * Everyone placed in the cohort and track, split into those a bulk issue would reach and
   * those it would skip. The preview and the bulk issue both read this, so they cannot disagree.
   */
  async candidates(cohortId: string, trackId: string): Promise<CertificateCandidatesDto> {
    const { eligible, skipped } = await this.sort(cohortId, trackId);
    return { eligible: eligible.map((student) => this.candidate(student)), skipped };
  }

  // ── Changing ───────────────────────────────────────────────────────────────

  async issue(dto: IssueCertificateDto, user: AuthenticatedUser): Promise<CertificateDto> {
    const student = await this.db.student.findUnique({
      where: { id: dto.studentId },
      select: candidateSelect,
    });
    if (!student) throw DomainError.validation('studentId', 'That student does not exist.');
    if (!student.cohortId || !student.trackId) {
      throw DomainError.validation(
        'studentId',
        'This student is not placed in a cohort and track, so there is nothing to certify.',
      );
    }
    if (student.status !== StudentStatus.GRADUATED) {
      throw DomainError.unprocessable(
        ErrorCode.INVALID_STATUS_CHANGE,
        'Only a graduate can be given a certificate. Mark this student as graduated first.',
        'studentId',
      );
    }
    if (!fullName(student.user.profile)) {
      throw DomainError.validation('studentId', SKIP_MESSAGES.NO_NAME);
    }
    if (await this.holdsLive(student.id, student.cohortId, student.trackId)) {
      throw DomainError.conflict(ErrorCode.CONFLICT, SKIP_MESSAGES.ALREADY_CERTIFIED, 'studentId');
    }
    const { row, emailId } = await this.create(student, dto.title, user);
    await this.outbox.dispatch(emailId ? [emailId] : []);
    return this.present(row, true);
  }

  /**
   * Each certificate is its own transaction, so one failure never undoes the others. Someone
   * certified by another admin in the same moment is reported as skipped, not as an error.
   */
  async issueBulk(
    dto: BulkIssueCertificatesDto,
    user: AuthenticatedUser,
  ): Promise<BulkIssueResultDto> {
    const { eligible, skipped } = await this.sort(dto.cohortId, dto.trackId);
    const issued: CertificateDto[] = [];
    const emailIds: string[] = [];
    for (const student of eligible) {
      try {
        const { row, emailId } = await this.create(student, dto.title, user);
        issued.push(this.present(row, true));
        if (emailId) emailIds.push(emailId);
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2002') throw err;
        skipped.push(this.skip(student, 'ALREADY_CERTIFIED'));
      }
    }
    await this.outbox.dispatch(emailIds);
    return { issued, skipped };
  }

  /** No email is sent: whoever revokes it tells the holder in their own words. */
  async revoke(id: string, reason: string, user: AuthenticatedUser): Promise<CertificateDto> {
    const existing = await this.db.certificate.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!existing) throw notFound();
    if (existing.status === CertificateStatus.REVOKED) {
      throw DomainError.conflict(ErrorCode.CONFLICT, 'This certificate is already revoked.');
    }
    const row = await this.db.certificate.update({
      where: { id },
      data: {
        status: CertificateStatus.REVOKED,
        revokedAt: this.clock.now(),
        revokedById: user.id,
        revokedReason: reason,
      },
      include: certificateInclude,
    });
    return this.present(row, true);
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  /** The certificate, if the caller is an admin, teaches its track or holds it. Else "not found". */
  private async open(id: string, user: AuthenticatedUser) {
    const row = await this.db.certificate.findUnique({
      where: { id },
      include: certificateInclude,
    });
    if (!row) throw notFound();
    if (ADMIN_ROLES.includes(user.role)) return { row, staff: true };
    if (row.student.userId === user.id) return { row, staff: false };
    if (isTeacher(user)) {
      const teaches = await this.db.trackTutor.count({
        where: { trackId: row.trackId, tutor: { userId: user.id } },
      });
      if (teaches > 0) return { row, staff: true };
    }
    throw notFound();
  }

  private async holdsLive(studentId: string, cohortId: string, trackId: string) {
    const live = await this.db.certificate.count({
      where: { studentId, cohortId, trackId, status: CertificateStatus.ISSUED },
    });
    return live > 0;
  }

  private async sort(cohortId: string, trackId: string) {
    const [cohort, track] = await Promise.all([
      this.db.cohort.findUnique({ where: { id: cohortId }, select: { id: true } }),
      this.db.track.findUnique({ where: { id: trackId }, select: { id: true } }),
    ]);
    if (!cohort) throw DomainError.validation('cohortId', 'That cohort does not exist.');
    if (!track) throw DomainError.validation('trackId', 'That track does not exist.');
    const [students, live] = await Promise.all([
      this.db.student.findMany({
        where: { cohortId, trackId },
        select: candidateSelect,
        orderBy: [{ studentNumber: 'asc' }],
      }),
      this.db.certificate.findMany({
        where: { cohortId, trackId, status: CertificateStatus.ISSUED },
        select: { studentId: true },
      }),
    ]);
    const certified = new Set(live.map((row) => row.studentId));
    const eligible: Candidate[] = [];
    const skipped: SkippedCandidateDto[] = [];
    for (const student of students) {
      const reason: SkipReason | null = certified.has(student.id)
        ? 'ALREADY_CERTIFIED'
        : student.status !== StudentStatus.GRADUATED
          ? 'NOT_GRADUATED'
          : !fullName(student.user.profile)
            ? 'NO_NAME'
            : null;
      if (reason) skipped.push(this.skip(student, reason));
      else eligible.push(student);
    }
    return { eligible, skipped };
  }

  /**
   * Writes the certificate and its email in one transaction: either both exist or neither.
   * The caller hands the email to the queue once this has committed.
   */
  private create(student: Candidate, title: string | undefined, user: AuthenticatedUser) {
    return this.txHost.withTransaction(async () => {
      const now = this.clock.now();
      const [{ number }] = await this.db.$queryRaw<{ number: bigint }[]>`
        SELECT nextval('certificate_serial_seq') AS number`;
      const row = await this.db.certificate.create({
        data: {
          id: newId(),
          code: newCertificateCode(),
          serial: certificateSerial(now, number),
          studentId: student.id,
          cohortId: student.cohortId as string,
          trackId: student.trackId as string,
          recipientName: fullName(student.user.profile).slice(0, 200),
          trackName: student.track?.name ?? '',
          cohortName: student.cohort?.name ?? '',
          title: title ?? DEFAULT_CERTIFICATE_TITLE,
          issuedAt: now,
          issuedById: user.id,
        },
        include: certificateInclude,
      });
      // Transactional mail ('certificate.issued' in NotificationPolicy is always sent, so no
      // preference is read), keyed by the certificate so it can only ever be written once.
      const emailId = await this.outbox.enqueueOnce(`certificate-issued:${row.id}`, {
        template: 'certificate-issued',
        to: student.user.email,
        userId: student.user.id,
        subject: `Your ${row.title} - Heirs Tech Academy`,
        data: {
          Name: student.user.profile?.firstName?.trim() || 'there',
          Email: student.user.email,
          CertificateTitle: row.title,
          RecipientName: row.recipientName,
          TrackName: row.trackName,
          CohortName: row.cohortName,
          Serial: row.serial,
          IssuedOn: printedDate(row.issuedAt),
          VerifyCode: formatCertificateCode(row.code),
          VerifyUrl: this.verifyUrl(row.code),
          PortalUrl: this.links.signIn(),
        },
      });
      return { row, emailId };
    });
  }

  private candidate(student: Candidate): CertificateCandidateDto {
    return {
      studentId: student.id,
      studentNumber: student.studentNumber,
      name: fullName(student.user.profile),
    };
  }

  private skip(student: Candidate, reason: SkipReason): SkippedCandidateDto {
    return { ...this.candidate(student), reason, message: SKIP_MESSAGES[reason] };
  }

  /** `staff` adds who issued and revoked it; a holder is not told which member of staff did. */
  private present(row: CertificateRow, staff: boolean): CertificateDto {
    return {
      id: row.id,
      code: row.code,
      serial: row.serial,
      title: row.title,
      status: row.status,
      recipientName: row.recipientName,
      trackName: row.trackName,
      cohortName: row.cohortName,
      studentId: row.studentId,
      studentNumber: row.student.studentNumber,
      cohortId: row.cohortId,
      trackId: row.trackId,
      issuedAt: row.issuedAt.toISOString(),
      revokedAt: row.revokedAt?.toISOString() ?? null,
      revokedReason: row.revokedReason,
      verifyUrl: this.verifyUrl(row.code),
      ...(staff
        ? {
            issuedByName: fullName(row.issuedBy.profile) || null,
            revokedByName: row.revokedBy ? fullName(row.revokedBy.profile) || null : null,
          }
        : {}),
    };
  }
}
