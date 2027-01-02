import { Inject, Injectable } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { isEmail } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { pagination } from '../../common/dto/pagination.dto';
import { sortedBy, type SortOrder } from '../../common/dto/sorting.dto';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { sha256Hex } from '../../common/utils/crypto.util';
import { decodeUpload, DOCUMENT_TYPES } from '../../common/utils/upload.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { ObjectStorage } from '../../core/storage/object-storage';
import type { Prisma } from '../../generated/prisma/client';
import { ApplicationStatus, Role, StudentStatus, UserStatus } from '../../generated/prisma/enums';
import { DistributionsService } from '../assessments/distributions.service';
import { applicationsCloseAt } from '../cohorts/cohort-dates';
import { NO_PASSWORD } from '../identity/password-hasher.service';
import { UserAccountRepository } from '../identity/user-account.repository';
import { ApplicationMailer } from './application-mailer.service';
import {
  applicationInclude,
  type ApplicationRow,
  ApplicationStore,
  callerMetadata,
  FORM_UPLOAD_PREFIX,
  metadataOf,
} from './application-store.service';
import type {
  BulkReviewDocumentsDto,
  BulkUpdateApplicationStatusDto,
  CreateApplicationDto,
  ExportApplicationsQueryDto,
  ListApplicationsQueryDto,
  ResponseItemDto,
  ReviewDocumentDto,
  UpdateApplicationDto,
  UploadFileDto,
} from './applications.dto';
import { documentFileName } from './document-names';
import { checkEnrolment } from './onboarding-documents';

/** Which status may follow which. Anything else is refused, so an application cannot skip a stage. */
/** The most rows one export returns. Beyond it the caller is told to narrow the filters. */
export const APPLICATION_EXPORT_LIMIT = 5000;

export const ALLOWED_STATUS_CHANGES: Record<ApplicationStatus, ApplicationStatus[]> = {
  PENDING: [ApplicationStatus.REVIEWING, ApplicationStatus.REJECTED],
  REVIEWING: [
    ApplicationStatus.APPROVED,
    ApplicationStatus.REJECTED,
    ApplicationStatus.ASSESSMENT_SCHEDULED,
    ApplicationStatus.ADMISSION_OFFERED,
  ],
  APPROVED: [
    ApplicationStatus.ASSESSMENT_SCHEDULED,
    ApplicationStatus.ADMISSION_OFFERED,
    ApplicationStatus.REJECTED,
  ],
  ASSESSMENT_SCHEDULED: [ApplicationStatus.ASSESSMENT_SUBMITTED, ApplicationStatus.REJECTED],
  ASSESSMENT_SUBMITTED: [ApplicationStatus.AWAITING_ADMISSION, ApplicationStatus.REJECTED],
  AWAITING_ADMISSION: [ApplicationStatus.ADMISSION_OFFERED, ApplicationStatus.REJECTED],
  ADMISSION_OFFERED: [ApplicationStatus.ADMISSION_ACCEPTED, ApplicationStatus.ADMISSION_REJECTED],
  ADMISSION_ACCEPTED: [ApplicationStatus.APPROVED, ApplicationStatus.REJECTED],
  ADMISSION_REJECTED: [],
  REJECTED: [ApplicationStatus.REVIEWING],
};

/** "ASSESSMENT_SCHEDULED" as an admin reads it. */
const inWords = (status: ApplicationStatus) => status.toLowerCase().replace(/_/g, ' ');

/** Statuses that count as "an offer was made" in the offer email's tally. */
const OFFERED: ApplicationStatus[] = [
  ApplicationStatus.APPROVED,
  ApplicationStatus.ADMISSION_OFFERED,
  ApplicationStatus.ADMISSION_ACCEPTED,
];

/**
 * A student still being onboarded: the only ones a document review may move. One whose
 * documents were accepted is included until they are enrolled, so a second look that rejects
 * a document still sends it back.
 */
const ONBOARDING: StudentStatus[] = [
  StudentStatus.ONBOARDING,
  StudentStatus.ONBOARDING_SUBMITTED,
  StudentStatus.ONBOARDING_REJECTED,
  StudentStatus.ONBOARDING_ACCEPTED,
];

const MAX_DOCUMENTS = 30;

const linkInvalid = (message = 'Verification link is invalid or has expired.') =>
  DomainError.badRequest(ErrorCode.LINK_INVALID, message);
const closed = (message: string) => DomainError.badRequest(ErrorCode.APPLICATIONS_CLOSED, message);

/** Name, email and phone as answered in the form, for applications that do not send them apart. */
export function personalInfoFrom(responses: ResponseItemDto[]) {
  const info: { email?: string; firstName?: string; lastName?: string; phone?: string } = {};
  for (const response of responses) {
    const answer = typeof response.answer === 'string' ? response.answer.trim() : '';
    if (!answer) continue;
    const label = response.fieldLabel.toLowerCase();
    if (!info.email && response.fieldType === 'email') info.email = answer.toLowerCase();
    else if (!info.phone && response.fieldType === 'tel') info.phone = answer;
    else if (!info.firstName && label.includes('first name')) info.firstName = answer;
    else if (!info.lastName && (label.includes('last name') || label.includes('surname'))) {
      info.lastName = answer;
    }
  }
  return info;
}

type Sort = NonNullable<ListApplicationsQueryDto['sort']>;
const SORT: Record<Sort, (order: SortOrder) => Prisma.ApplicationOrderByWithRelationInput> = {
  name: (firstName) => ({ firstName }),
  track: (name) => ({ track: { name } }),
  status: (status) => ({ status }),
  submittedAt: (submittedAt) => ({ submittedAt }),
};

@Injectable()
export class ApplicationsService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly store: ApplicationStore,
    private readonly mailer: ApplicationMailer,
    private readonly users: UserAccountRepository,
    private readonly distributions: DistributionsService,
    private readonly storage: ObjectStorage,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  // ── Reading ────────────────────────────────────────────────────────────────

  /** The list's filters. The export uses them too, so the two can never disagree. */
  private matching(query: ExportApplicationsQueryDto): Prisma.ApplicationWhereInput {
    return {
      ...(query.status ? { status: query.status } : {}),
      ...(query.cohortId ? { cohortId: query.cohortId } : {}),
      ...(query.trackId ? { trackId: query.trackId } : {}),
      ...(query.applicationFormId ? { applicationFormId: query.applicationFormId } : {}),
      ...(query.search
        ? {
            OR: [
              { applicantEmail: { contains: query.search, mode: 'insensitive' } },
              { firstName: { contains: query.search, mode: 'insensitive' } },
              { lastName: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
  }

  /**
   * Every application matching the list's filters, as flat rows for a spreadsheet. At most
   * `APPLICATION_EXPORT_LIMIT` rows, newest first; `truncated` says when there were more, so
   * the caller can tell the person to narrow the filters. Answers and documents are left out.
   */
  async export(query: ExportApplicationsQueryDto) {
    const where = this.matching(query);
    const [rows, total] = await Promise.all([
      this.db.application.findMany({
        where,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          applicantEmail: true,
          phone: true,
          status: true,
          submittedAt: true,
          reviewedAt: true,
          cohort: { select: { name: true } },
          track: { select: { name: true } },
          applicationForm: { select: { name: true } },
        },
        orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
        take: APPLICATION_EXPORT_LIMIT,
      }),
      this.db.application.count({ where }),
    ]);
    return {
      applications: rows.map((row) => ({
        id: row.id,
        firstName: row.firstName,
        lastName: row.lastName,
        email: row.applicantEmail,
        phone: row.phone,
        status: row.status,
        cohort: row.cohort?.name ?? null,
        track: row.track?.name ?? null,
        applicationForm: row.applicationForm?.name ?? null,
        submittedAt: row.submittedAt.toISOString(),
        reviewedAt: row.reviewedAt?.toISOString() ?? null,
      })),
      total,
      limit: APPLICATION_EXPORT_LIMIT,
      truncated: total > rows.length,
    };
  }

  async list(query: ListApplicationsQueryDto) {
    const where = this.matching(query);
    // Counts cover the whole cohort, track and form, so the tiles do not move with the page,
    // the search or the status filter.
    const scope: Prisma.ApplicationWhereInput = {
      ...(query.cohortId ? { cohortId: query.cohortId } : {}),
      ...(query.trackId ? { trackId: query.trackId } : {}),
      ...(query.applicationFormId ? { applicationFormId: query.applicationFormId } : {}),
    };
    const [rows, total, counts] = await Promise.all([
      this.db.application.findMany({
        where,
        include: applicationInclude,
        orderBy: sortedBy<Sort, Prisma.ApplicationOrderByWithRelationInput>(query, SORT, [
          { submittedAt: 'desc' },
          { id: 'desc' },
        ]),
        skip: query.skip,
        take: query.limit,
      }),
      this.db.application.count({ where }),
      this.db.application.groupBy({ by: ['status'], where: scope, _count: { _all: true } }),
    ]);
    return {
      applications: await Promise.all(
        rows.map((row) => this.store.present(row, 'staff', { list: true })),
      ),
      pagination: pagination(query, total),
      stats: Object.fromEntries(counts.map((row) => [row.status, row._count._all])),
    };
  }

  /** Everything for an admin, their own application for the applicant, the status for anyone else. */
  async get(id: string, user: AuthenticatedUser | null, email: string | undefined) {
    const row = await this.store.find(id);
    return this.store.present(row, this.store.viewerOf(row, user, email));
  }

  // ── Applying ───────────────────────────────────────────────────────────────

  /**
   * An applicant sends the one-time token from their emailed link, which says whose application
   * this is and for which cohort and form. An admin may apply for someone by email instead.
   */
  async create(input: CreateApplicationDto, user: AuthenticatedUser | null) {
    const admin = user !== null && ADMIN_ROLES.includes(user.role);
    if (!admin && !input.nonceToken) {
      throw DomainError.unauthenticated('Open the link we emailed you to send your application.');
    }
    const { id, emailIds } = await this.insert(input);
    await this.mailer.dispatch(emailIds);
    return this.store.present(await this.store.find(id), admin ? 'staff' : 'applicant');
  }

  @Transactional()
  private async insert(input: CreateApplicationDto) {
    const now = this.clock.now();
    const answered = personalInfoFrom(input.responses);

    let email: string;
    let linkUserId: string | null = null;
    if (input.nonceToken) {
      const nonce = await this.db.applicationNonceToken.findFirst({
        where: { token: sha256Hex(input.nonceToken), usedAt: null, expiresAt: { gt: now } },
        include: { user: { select: { id: true, email: true } } },
      });
      if (!nonce) throw linkInvalid();
      if (nonce.cohortId !== input.cohortId || nonce.formId !== input.applicationFormId) {
        throw linkInvalid('This link is for a different application form.');
      }
      email = nonce.user.email.toLowerCase();
      linkUserId = nonce.user.id;
      // Only one request wins the link, so a double submit cannot make two applications.
      const used = await this.db.applicationNonceToken.updateMany({
        where: { id: nonce.id, usedAt: null },
        data: { usedAt: now },
      });
      if (used.count !== 1) throw linkInvalid();
    } else {
      const given = input.applicantEmail ?? answered.email;
      if (!given || !isEmail(given)) {
        throw DomainError.validation(
          'applicantEmail',
          'Enter the applicant’s email, or include an email field in the form.',
        );
      }
      email = given.toLowerCase();
    }

    const cohort = await this.db.cohort.findUnique({
      where: { id: input.cohortId },
      include: { tracks: { select: { trackId: true } } },
    });
    if (!cohort) throw DomainError.validation('cohortId', 'That cohort does not exist.');
    if (!cohort.acceptingApplications) {
      throw closed('This cohort is not currently accepting applications.');
    }
    if (cohort.applicationStartAt && now < cohort.applicationStartAt) {
      throw closed('Applications for this cohort have not opened yet.');
    }
    if (cohort.applicationEndAt && now >= applicationsCloseAt(cohort.applicationEndAt)) {
      throw closed('Applications for this cohort have closed.');
    }
    if (cohort.applicationFormId && cohort.applicationFormId !== input.applicationFormId) {
      throw DomainError.validation(
        'applicationFormId',
        'This is not the application form this cohort uses.',
      );
    }
    const form = await this.db.applicationForm.findUnique({
      where: { id: input.applicationFormId },
      select: { isActive: true },
    });
    if (!form) {
      throw DomainError.validation('applicationFormId', 'That application form does not exist.');
    }
    if (!form.isActive) throw closed('This application form is no longer in use.');
    if (input.trackId && !cohort.tracks.some((track) => track.trackId === input.trackId)) {
      throw DomainError.validation('trackId', 'This cohort does not offer that track.');
    }
    for (const response of input.responses) {
      if (
        response.fieldType === 'file' &&
        typeof response.answer === 'string' &&
        response.answer !== '' &&
        !response.answer.startsWith(FORM_UPLOAD_PREFIX)
      ) {
        throw DomainError.validation('responses', 'Upload the file again and resubmit.');
      }
    }

    // Two submissions for one person wait for each other, so the checks below hold.
    await this.db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`apply:${email}`}))`;
    const sameEmail = { applicantEmail: { equals: email, mode: 'insensitive' as const } };
    const accepted = await this.db.application.count({
      where: { ...sameEmail, status: ApplicationStatus.ADMISSION_ACCEPTED },
    });
    if (accepted > 0) {
      throw DomainError.conflict(
        ErrorCode.ALREADY_APPLIED,
        'You cannot apply to another cohort after accepting an admission offer.',
      );
    }
    const open = await this.db.application.count({
      where: {
        ...sameEmail,
        cohortId: cohort.id,
        status: { notIn: [ApplicationStatus.REJECTED, ApplicationStatus.ADMISSION_REJECTED] },
      },
    });
    if (open > 0) {
      throw DomainError.conflict(
        ErrorCode.ALREADY_APPLIED,
        'You have already applied to this cohort.',
      );
    }

    const firstName = input.firstName || answered.firstName || '';
    const lastName = input.lastName || answered.lastName || '';
    const phone = input.phone || answered.phone || '';
    const userId = linkUserId ?? (await this.accountFor(email));
    await this.fillProfile(userId, { firstName, lastName, phone }, linkUserId !== null);

    const application = await this.db.application.create({
      data: {
        applicantEmail: email,
        firstName,
        lastName,
        phone,
        submittedAt: now,
        cohortId: cohort.id,
        trackId: input.trackId ?? null,
        applicationFormId: input.applicationFormId,
        // `userId` is ours: it decides whose student record an accepted offer creates.
        metadata: { ...callerMetadata(input.metadata), userId },
        responses: input.responses as unknown as Prisma.InputJsonValue,
      },
      include: applicationInclude,
    });
    const emailId = await this.mailer.queueReceived(application, userId);
    return { id: application.id, emailIds: [emailId] };
  }

  /** The account an admin-made application belongs to: the one with that email, or a new one. */
  private async accountFor(email: string): Promise<string> {
    const existing = await this.users.findByEmail(email);
    if (existing) return existing.id;
    const created = await this.users.create({
      email,
      // No password yet: the welcome email, on enrolment, carries the link to choose one.
      passwordHash: NO_PASSWORD,
      role: Role.STUDENT,
      status: UserStatus.PENDING,
    });
    return created.id;
  }

  /**
   * Copies the applicant's name and phone to their profile. Someone applying through their own
   * link may replace what is there; an application made for them only fills gaps, and never on
   * a staff account.
   */
  private async fillProfile(
    userId: string,
    values: { firstName: string; lastName: string; phone: string },
    own: boolean,
  ): Promise<void> {
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: { role: true, profile: true },
    });
    if (!user || user.role !== Role.STUDENT) return;
    const profile = user.profile;
    if (!profile) {
      await this.db.profile.create({
        data: {
          userId,
          firstName: values.firstName,
          lastName: values.lastName,
          phone: values.phone || null,
        },
      });
      return;
    }
    const pick = (current: string | null, next: string) =>
      next && (own || !current) ? next : undefined;
    await this.db.profile.update({
      where: { userId },
      data: {
        firstName: pick(profile.firstName, values.firstName),
        lastName: pick(profile.lastName, values.lastName),
        phone: pick(profile.phone, values.phone),
      },
    });
  }

  // ── Changing ───────────────────────────────────────────────────────────────

  async update(id: string, input: UpdateApplicationDto) {
    const existing = await this.store.find(id);
    const reserved = Object.keys(input.metadata ?? {}).filter(
      (key) => !(key in callerMetadata(input.metadata)),
    );
    if (reserved.length) {
      throw DomainError.validation('metadata', `${reserved.join(', ')} cannot be changed here.`);
    }
    await this.db.application.update({
      where: { id },
      data: {
        firstName: input.firstName,
        lastName: input.lastName,
        phone: input.phone,
        metadata: input.metadata
          ? ({ ...metadataOf(existing), ...input.metadata } as Prisma.InputJsonValue)
          : undefined,
        responses: input.responses as unknown as Prisma.InputJsonValue | undefined,
      },
    });
    return this.store.present(await this.store.find(id), 'staff');
  }

  async updateStatus(id: string, status: ApplicationStatus, reviewerId: string) {
    const emailIds = await this.changeStatus(id, status, reviewerId);
    await this.mailer.dispatch(emailIds);
    return this.store.present(await this.store.find(id), 'staff');
  }

  /** Each application is checked and moved on its own, so one that cannot move does not stop the rest. */
  async bulkUpdateStatus(input: BulkUpdateApplicationStatusDto, reviewerId: string) {
    let updatedCount = 0;
    const skipped: { id: string; reason: string }[] = [];
    for (const id of input.applicationIds) {
      try {
        await this.mailer.dispatch(await this.changeStatus(id, input.status, reviewerId));
        updatedCount += 1;
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        skipped.push({ id, reason: error.message });
      }
    }
    return { updatedCount, skipped };
  }

  @Transactional()
  private async changeStatus(
    id: string,
    status: ApplicationStatus,
    reviewerId: string,
  ): Promise<string[]> {
    const application = await this.store.lock(id);
    const allowed = ALLOWED_STATUS_CHANGES[application.status];
    if (!allowed.includes(status)) {
      throw DomainError.conflict(
        ErrorCode.INVALID_STATUS_CHANGE,
        allowed.length
          ? `An application that is ${inWords(application.status)} can only become ${allowed.map(inWords).join(' or ')}.`
          : `An application that is ${inWords(application.status)} cannot be changed.`,
        'status',
      );
    }

    const emailIds: string[] = [];
    if (status === ApplicationStatus.ASSESSMENT_SCHEDULED) {
      const test = application.cohortId
        ? await this.distributions.entryTestFor(application.cohortId, application.trackId)
        : null;
      if (!test) {
        // Telling an applicant their test is ready when none is open leaves them stuck.
        throw DomainError.unprocessable(
          ErrorCode.ASSESSMENT_NOT_READY,
          'No entry test is open for this cohort and track yet. Publish one, then try again.',
        );
      }
      emailIds.push(await this.mailer.queueAssessmentReady(application, test));
    } else if (status === ApplicationStatus.ADMISSION_OFFERED) {
      const sameForm = { applicationFormId: application.applicationFormId };
      const [total, offered] = application.applicationFormId
        ? await Promise.all([
            this.db.application.count({ where: sameForm }),
            this.db.application.count({
              where: { ...sameForm, id: { not: id }, status: { in: OFFERED } },
            }),
          ])
        : [0, -1];
      emailIds.push(
        await this.mailer.queueAdmissionOffered(application, { total, accepted: offered + 1 }),
      );
    } else if (status === ApplicationStatus.REJECTED) {
      emailIds.push(await this.mailer.queueRejected(application));
    } else if (status === ApplicationStatus.APPROVED) {
      // Approval is what lets a waiting applicant sign in. Suspended accounts stay as they are.
      const userId = metadataOf(application).userId;
      if (typeof userId === 'string') {
        await this.db.user.updateMany({
          where: { id: userId, status: UserStatus.PENDING },
          data: { status: UserStatus.ACTIVE },
        });
      }
    }

    await this.db.application.update({
      where: { id },
      data: {
        // A submitted assessment needs no further step from staff before the admission decision.
        status:
          status === ApplicationStatus.ASSESSMENT_SUBMITTED
            ? ApplicationStatus.AWAITING_ADMISSION
            : status,
        reviewerId,
        reviewedAt: this.clock.now(),
      },
    });
    return emailIds;
  }

  async addNote(id: string, note: string, authorId: string) {
    await this.store.find(id);
    await this.db.applicationNote.create({
      data: { applicationId: id, authorId, note, createdAt: this.clock.now() },
    });
    return this.store.present(await this.store.find(id), 'staff');
  }

  // ── Documents ──────────────────────────────────────────────────────────────

  /** A file an admin attaches to the application. It is not part of onboarding, so it is not reviewed. */
  async addDocument(id: string, input: UploadFileDto) {
    const application = await this.store.find(id);
    if (application.documents.length >= MAX_DOCUMENTS) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        `An application can hold ${MAX_DOCUMENTS} documents at most.`,
      );
    }
    const file = decodeUpload(
      { contentType: input.contentType ?? '', base64Data: input.base64Data },
      DOCUMENT_TYPES,
      'Upload a PDF, an image or an Office file.',
    );
    const now = this.clock.now();
    const fileName = documentFileName(application, input.metadata?.type, input.fileName, now);
    const key = `applications/${id}/${randomUUID()}-${fileName}`;
    await this.storage.put(key, file.buffer, file.contentType);
    try {
      await this.db.applicationDocument.create({
        data: {
          applicationId: id,
          fileKey: key,
          fileName,
          fileType: file.contentType,
          uploadedAt: now,
        },
      });
    } catch (error) {
      await this.storage.delete(key);
      throw error;
    }
    return this.store.present(await this.store.find(id), 'staff');
  }

  async reviewDocument(
    id: string,
    documentId: string,
    input: ReviewDocumentDto,
    reviewerId: string,
  ) {
    return this.review(id, [documentId], input, reviewerId);
  }

  async bulkReviewDocuments(id: string, input: BulkReviewDocumentsDto, reviewerId: string) {
    return this.review(id, input.documentIds, input, reviewerId);
  }

  private async review(
    id: string,
    documentIds: string[],
    input: ReviewDocumentDto,
    reviewerId: string,
  ) {
    if (input.status === 'rejected' && !input.rejectionReason?.trim()) {
      throw DomainError.validation('rejectionReason', 'Say why the document is rejected.');
    }
    const emailIds = await this.recordReview(id, documentIds, input, reviewerId);
    await this.mailer.dispatch(emailIds);
    return this.store.present(await this.store.find(id), 'staff');
  }

  @Transactional()
  private async recordReview(
    id: string,
    documentIds: string[],
    input: ReviewDocumentDto,
    reviewerId: string,
  ): Promise<string[]> {
    const application = await this.store.lock(id);
    const known = new Set(application.documents.map((doc) => doc.id));
    if (documentIds.some((documentId) => !known.has(documentId))) {
      throw DomainError.notFound('Document not found on this application');
    }
    const now = this.clock.now();
    await this.db.applicationDocument.updateMany({
      where: { id: { in: documentIds }, applicationId: id },
      data: {
        reviewStatus: input.status,
        reviewedBy: reviewerId,
        reviewedAt: now,
        rejectionReason: input.status === 'rejected' ? input.rejectionReason!.trim() : null,
      },
    });
    return this.settleOnboarding(await this.store.find(id), now);
  }

  /**
   * Once every onboarding document has a decision, the student moves on: to "documents
   * accepted" (`ONBOARDING_ACCEPTED`, shown as Verified) when every required one is approved, or back to the
   * applicant (with an email listing what to replace) when any is rejected. With none rejected
   * and one still to arrive, they wait for it. Reviewing one
   * document or many goes through here, so both end in the same place.
   *
   * It never enrols. Enrolling is the admin's next step on the student (decision 41), and is
   * what sends the welcome email and lets the student sign in. Files an admin attached carry no
   * review status and are not counted.
   */
  private async settleOnboarding(application: ApplicationRow, now: Date): Promise<string[]> {
    const documents = application.documents.filter((doc) => doc.reviewStatus !== null);
    const decided = documents.every(
      (doc) => doc.reviewStatus === 'approved' || doc.reviewStatus === 'rejected',
    );
    if (!documents.length || !decided) return [];
    const rejected = documents.filter((doc) => doc.reviewStatus === 'rejected');
    const metadata = metadataOf(application);
    if (typeof metadata.studentId !== 'string') return [];
    // All approved so far, but a required document never arrived: not verified yet. If a rejection
    // was just taken back, the student waits again where they were before it.
    if (!rejected.length && !checkEnrolment(documents, application.track?.name).ready) {
      await this.db.student.updateMany({
        where: { id: metadata.studentId, status: StudentStatus.ONBOARDING_REJECTED },
        data: {
          status: metadata.onboardingCompleted
            ? StudentStatus.ONBOARDING_SUBMITTED
            : StudentStatus.ONBOARDING,
        },
      });
      return [];
    }

    const moved = await this.db.student.updateMany({
      where: { id: metadata.studentId, status: { in: ONBOARDING } },
      data: {
        status: rejected.length
          ? StudentStatus.ONBOARDING_REJECTED
          : StudentStatus.ONBOARDING_ACCEPTED,
      },
    });
    if (moved.count !== 1) return [];
    await this.db.application.update({
      where: { id: application.id },
      data: {
        metadata: {
          ...metadata,
          [rejected.length ? 'documentsRejectedAt' : 'documentsApprovedAt']: now.toISOString(),
        } as Prisma.InputJsonValue,
      },
    });
    return rejected.length ? [await this.mailer.queueDocumentsRejected(application, rejected)] : [];
  }
}
