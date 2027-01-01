import { Injectable } from '@nestjs/common';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { DOCUMENT_URL_TTL_SECONDS, ObjectStorage } from '../../core/storage/object-storage';
import type { Prisma } from '../../generated/prisma/client';
import { AssessmentSessionStatus } from '../../generated/prisma/enums';

export const applicationInclude = {
  cohort: {
    select: {
      id: true,
      name: true,
      status: true,
      acceptingApplications: true,
      startDate: true,
      endDate: true,
      applicationStartAt: true,
      applicationEndAt: true,
    },
  },
  track: { select: { id: true, name: true, status: true } },
  applicationForm: { select: { id: true, name: true, isActive: true } },
  reviewer: { select: { id: true, email: true } },
  notes: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
  documents: { orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }] },
} satisfies Prisma.ApplicationInclude;

export type ApplicationRow = Prisma.ApplicationGetPayload<{ include: typeof applicationInclude }>;

/**
 * Who is looking. `staff` sees everything; `applicant` sees their own application without the
 * reviewers' notes; `anonymous` holds only the id and sees where the application stands.
 */
export type Viewer = 'staff' | 'applicant' | 'anonymous';

/**
 * The applicant's latest attempt at the entry test: none yet, one still open, one handed in,
 * or one whose time ran out before it was handed in.
 */
export interface EntryTestProgress {
  state: 'not_started' | 'in_progress' | 'submitted' | 'expired';
  startedAt: string | null;
  submittedAt: string | null;
  /** The distribution the attempt was made on: a test given since then is a new one. */
  distributionId: string | null;
}

/** Keys of `metadata` that only this service writes. Callers cannot set or change them. */
export const RESERVED_METADATA_KEYS = [
  'userId',
  'studentId',
  'admissionAcceptedAt',
  'admissionDeclinedAt',
  'termsAcceptedAt',
  'termsAcceptedVersion',
  'onboardingCompleted',
  'onboardingSubmittedAt',
  'onboardingResubmittedAt',
  'emergencyContactCount',
  'documentsApprovedAt',
  'documentsRejectedAt',
] as const;

/** Where a file uploaded from the application form is kept. Nothing else is signed as an answer. */
export const FORM_UPLOAD_PREFIX = 'applications/form-uploads/';
const FORM_UPLOAD_KEY = /applications\/form-uploads\/[A-Za-z0-9-]+\.[A-Za-z0-9]+/;

export const notFound = () => DomainError.notFound('Application not found');

export function metadataOf(row: { metadata: unknown }): Record<string, unknown> {
  const value = row.metadata;
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

/** Drops the keys a caller may not set. */
export function callerMetadata(input: Record<string, string> | undefined): Record<string, string> {
  const reserved = new Set<string>(RESERVED_METADATA_KEYS);
  return Object.fromEntries(Object.entries(input ?? {}).filter(([key]) => !reserved.has(key)));
}

/** Reads, guards and presents applications for both the staff and the applicant services. */
@Injectable()
export class ApplicationStore extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly storage: ObjectStorage,
  ) {
    super(txHost);
  }

  async find(id: string): Promise<ApplicationRow> {
    const row = await this.db.application.findUnique({
      where: { id },
      include: applicationInclude,
    });
    if (!row) throw notFound();
    return row;
  }

  /** Holds the row until the transaction ends, so two requests cannot both act on one state. */
  async lock(id: string): Promise<ApplicationRow> {
    await this.db.$queryRaw`SELECT id FROM applications WHERE id = ${id}::uuid FOR UPDATE`;
    return this.find(id);
  }

  /**
   * How this caller relates to the application: an admin, the applicant (their email, sent with
   * the request or taken from their sign-in), or someone who only knows the id.
   */
  viewerOf(
    row: { applicantEmail: string },
    user: AuthenticatedUser | null,
    email: string | undefined,
  ): Viewer {
    if (user && ADMIN_ROLES.includes(user.role)) return 'staff';
    const owner = row.applicantEmail.toLowerCase();
    if (email && email.toLowerCase() === owner) return 'applicant';
    if (user && user.email.toLowerCase() === owner) return 'applicant';
    return 'anonymous';
  }

  /**
   * The applicant's own application. A wrong email gets the same answer as a wrong id, so
   * neither can be probed.
   */
  async ownedBy(
    id: string,
    email: string | undefined,
    user: AuthenticatedUser | null,
  ): Promise<ApplicationRow> {
    const row = await this.find(id);
    const owner = row.applicantEmail.toLowerCase();
    const proven = email?.toLowerCase() === owner || user?.email.toLowerCase() === owner;
    if (!proven) throw notFound();
    return row;
  }

  async present(row: ApplicationRow, viewer: Viewer, options: { list?: boolean } = {}) {
    const summary = {
      id: row.id,
      status: row.status,
      submittedAt: row.submittedAt.toISOString(),
      cohort: row.cohort
        ? {
            id: row.cohort.id,
            name: row.cohort.name,
            status: row.cohort.status,
            acceptingApplications: row.cohort.acceptingApplications,
            startDate: row.cohort.startDate.toISOString(),
            endDate: row.cohort.endDate.toISOString(),
            applicationStartAt: row.cohort.applicationStartAt?.toISOString() ?? null,
            applicationEndAt: row.cohort.applicationEndAt?.toISOString() ?? null,
          }
        : null,
      track: row.track
        ? { id: row.track.id, name: row.track.name, status: row.track.status }
        : null,
    };
    if (viewer === 'anonymous') return summary;

    const staff = viewer === 'staff';
    const documents = await Promise.all(
      row.documents.map(async (doc) => ({
        id: doc.id,
        fileKey: doc.fileKey,
        fileName: doc.fileName,
        fileType: doc.fileType,
        uploadedAt: doc.uploadedAt.toISOString(),
        url: await this.storage.signedUrl(doc.fileKey, DOCUMENT_URL_TTL_SECONDS),
        ocr: doc.ocrStatus
          ? {
              status: doc.ocrStatus,
              // The text read off a document can be long; lists and applicants do without it.
              extractedText: staff && !options.list ? doc.extractedText : null,
              extractionMethod: doc.extractionMethod,
              classifiedType: doc.classifiedType,
              classificationConfidence: doc.classificationConf,
              signatureDetected: doc.signatureDetected,
              signatureConfidence: doc.signatureConf,
              typeMismatch: metadataOf({ metadata: doc.ocrMetadata }).typeMismatch === true,
              processedAt: doc.ocrProcessedAt?.toISOString() ?? null,
              error: doc.ocrError,
            }
          : null,
        review: doc.reviewStatus
          ? {
              status: doc.reviewStatus,
              reviewedBy: staff ? doc.reviewedBy : null,
              reviewedAt: doc.reviewedAt?.toISOString() ?? null,
              rejectionReason: doc.rejectionReason,
            }
          : null,
      })),
    );

    return {
      ...summary,
      applicantEmail: row.applicantEmail,
      firstName: row.firstName,
      lastName: row.lastName,
      phone: row.phone,
      metadata: row.metadata ?? null,
      responses: await this.responsesWithLinks(row.responses),
      reviewedAt: row.reviewedAt?.toISOString() ?? null,
      reviewer: staff && row.reviewer ? { id: row.reviewer.id, email: row.reviewer.email } : null,
      applicationForm: row.applicationForm
        ? {
            id: row.applicationForm.id,
            name: row.applicationForm.name,
            isActive: row.applicationForm.isActive,
          }
        : null,
      notes: staff
        ? row.notes.map((note) => ({
            id: note.id,
            authorId: note.authorId,
            note: note.note,
            createdAt: note.createdAt.toISOString(),
          }))
        : [],
      documents,
      // One application at a time: a list does not need it and would pay a query per row.
      ...(options.list ? {} : { entryTest: await this.entryTestOf(row.id) }),
    };
  }

  /**
   * Where the applicant's entry test stands, read from their latest attempt. An attempt is
   * marked in the request that submits it, so `submitted` is true from that moment: the
   * applicant's page can say so without waiting for the application's status to move on.
   */
  async entryTestOf(applicationId: string): Promise<EntryTestProgress> {
    const latest = await this.db.assessmentSession.findFirst({
      where: { assignment: { applicationId } },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      select: { status: true, startedAt: true, completedAt: true, distributionId: true },
    });
    if (!latest) {
      return { state: 'not_started', startedAt: null, submittedAt: null, distributionId: null };
    }
    const submitted = latest.status === AssessmentSessionStatus.COMPLETED;
    return {
      state: submitted
        ? 'submitted'
        : latest.status === AssessmentSessionStatus.EXPIRED
          ? 'expired'
          : 'in_progress',
      startedAt: latest.startedAt.toISOString(),
      submittedAt: submitted ? (latest.completedAt?.toISOString() ?? null) : null,
      distributionId: latest.distributionId,
    };
  }

  /**
   * File answers are stored as the uploaded file's key (older ones as a full address). Each
   * becomes a short-lived link when read. Only files uploaded through the form are signed, so an
   * answer cannot be pointed at someone else's document.
   */
  private async responsesWithLinks(responses: unknown): Promise<unknown> {
    if (!Array.isArray(responses)) return responses ?? null;
    return Promise.all(
      responses.map(async (item: unknown) => {
        if (!item || typeof item !== 'object') return item;
        const { fieldType, answer } = item as { fieldType?: unknown; answer?: unknown };
        if (fieldType !== 'file' || typeof answer !== 'string') return item;
        const key = FORM_UPLOAD_KEY.exec(answer)?.[0];
        if (!key) return item;
        return { ...item, answer: await this.storage.signedUrl(key, DOCUMENT_URL_TTL_SECONDS) };
      }),
    );
  }
}
