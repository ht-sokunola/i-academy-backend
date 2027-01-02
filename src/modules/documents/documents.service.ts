import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Queue } from 'bullmq';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { SecretBox } from '../../common/utils/crypto.util';
import { newId } from '../../common/utils/id.util';
import type { SecurityConfig } from '../../config';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { DOCUMENT_URL_TTL_SECONDS, ObjectStorage } from '../../core/storage/object-storage';
import type { Prisma } from '../../generated/prisma/client';
import { DocumentVerificationStatus } from '../../generated/prisma/enums';
import { listOf } from '../assessments/assessments.dto';
import {
  DOCUMENTS_QUEUE,
  JOB_READ_DOCUMENT,
  READ_JOB_OPTIONS,
  READABLE_TYPES,
  type ReadableType,
  type Outcome,
} from './documents.constants';
import type {
  DecideVerificationDto,
  ListVerificationsQueryDto,
  SubmitVerificationDto,
} from './documents.dto';
import type { VerificationDto, VerificationStatusDto } from './documents.responses';
import { normaliseLabel } from './reader/document-reader';
import type { Reason } from './verification-rules';

const OWNER = {
  select: {
    id: true,
    userId: true,
    user: {
      select: {
        email: true,
        profile: { select: { firstName: true, lastName: true, dateOfBirth: true } },
      },
    },
  },
} as const;
const APPLICATION = {
  select: { id: true, applicantEmail: true, firstName: true, lastName: true },
} as const;

/** A check with the document it is about and whose document that is. */
export const WITH_DOCUMENT = {
  applicationDocument: { include: { application: APPLICATION } },
  studentDocument: { include: { student: OWNER } },
} as const;
export type VerificationRow = Prisma.DocumentVerificationGetPayload<{
  include: typeof WITH_DOCUMENT;
}>;

/** The outcome that stands: the admin's decision when there is one. */
const standing = (row: { decision: string | null; result: string | null }) =>
  (row.decision ?? row.result) as Outcome | null;

/** An uploaded file, wherever it was uploaded, and the person it belongs to. */
export interface DocumentRef {
  source: 'application' | 'student';
  id: string;
  fileKey: string;
  fileName: string;
  fileType: string | null;
  uploadedAt: Date;
  /** What was asked for when it was uploaded, when that was recorded. */
  askedFor: string | null;
  owner: {
    name: string;
    email: string;
    userId: string | null;
    applicationId: string | null;
    studentId: string | null;
  };
}

const ACTIVE: DocumentVerificationStatus[] = [
  DocumentVerificationStatus.PENDING,
  DocumentVerificationStatus.PROCESSING,
];

const notFound = () => DomainError.notFound('Document not found');

/** The type a file can be sent to the reader as, from its stored type or its name. */
export function readableType(fileType: string | null, fileName: string): ReadableType | null {
  const stored = (fileType ?? '').trim().toLowerCase();
  if (stored in READABLE_TYPES) return stored as ReadableType;
  if (stored) return null;
  const extension = fileName.toLowerCase().split('.').pop() ?? '';
  const byName = Object.entries(READABLE_TYPES).find(
    ([, ext]) => ext === extension || (ext === 'jpg' && extension === 'jpeg'),
  );
  return byName ? (byName[0] as ReadableType) : null;
}

export function refOf(row: VerificationRow): DocumentRef | null {
  if (row.applicationDocument) return applicationRef(row.applicationDocument);
  if (row.studentDocument) return studentRef(row.studentDocument);
  return null;
}

type ApplicationDocumentRow = NonNullable<VerificationRow['applicationDocument']>;
type StudentDocumentRow = NonNullable<VerificationRow['studentDocument']>;

function applicationRef(doc: ApplicationDocumentRow): DocumentRef {
  const asked = (doc.ocrMetadata as { expectedType?: unknown } | null)?.expectedType;
  return {
    source: 'application',
    id: doc.id,
    fileKey: doc.fileKey,
    fileName: doc.fileName,
    fileType: doc.fileType,
    uploadedAt: doc.uploadedAt,
    askedFor: typeof asked === 'string' ? asked : null,
    owner: {
      name: `${doc.application.firstName} ${doc.application.lastName}`.trim(),
      email: doc.application.applicantEmail,
      userId: null,
      applicationId: doc.application.id,
      studentId: null,
    },
  };
}

function studentRef(doc: StudentDocumentRow): DocumentRef {
  const profile = doc.student.user.profile;
  return {
    source: 'student',
    id: doc.id,
    fileKey: doc.fileKey,
    fileName: doc.fileName,
    fileType: doc.fileType,
    uploadedAt: doc.uploadedAt,
    askedFor: null,
    owner: {
      name: `${profile?.firstName ?? ''} ${profile?.lastName ?? ''}`.trim(),
      email: doc.student.user.email,
      userId: doc.student.userId,
      applicationId: null,
      studentId: doc.student.id,
    },
  };
}

/**
 * The `/verification` routes: asking for a document to be checked, following the check and
 * reading its result. Admins see every document; anyone else only their own. The reading
 * itself happens in the worker (`DocumentVerificationRunner`).
 */
@Injectable()
export class DocumentsService extends PrismaRepository {
  private readonly logger = new Logger(DocumentsService.name);
  private readonly box: SecretBox;

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @InjectQueue(DOCUMENTS_QUEUE) private readonly queue: Queue,
    private readonly storage: ObjectStorage,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService,
  ) {
    super(txHost);
    const security = config.getOrThrow<SecurityConfig>('security');
    this.box = new SecretBox(security.encryptionKey, security.previousEncryptionKeys);
  }

  // ── Reading ────────────────────────────────────────────────────────────────

  async list(query: ListVerificationsQueryDto, user: AuthenticatedUser) {
    const where: Prisma.DocumentVerificationWhereInput = {
      AND: [
        this.visibleTo(user),
        query.status ? { status: query.status } : {},
        query.verification_status
          ? {
              OR: [
                { decision: query.verification_status },
                { decision: null, result: query.verification_status },
              ],
            }
          : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.documentVerification.findMany({
        where,
        include: WITH_DOCUMENT,
        orderBy: [{ queuedAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.page_size,
      }),
      this.db.documentVerification.count({ where }),
    ]);
    // A list carries no extracted fields and no file links: those are on the single result.
    return listOf(
      'documents',
      rows.map((row) => this.summary(row)),
      total,
      query,
    );
  }

  /** Everything known about one document's check, with the fields read and a link to the file. */
  async result(fileId: string, user: AuthenticatedUser) {
    const { ref, row } = await this.open(fileId, user);
    if (!row) throw DomainError.notFound('This document has not been checked yet');
    return {
      ...this.summary(row),
      extracted_data: this.openExtracted(row.extractedEnc),
      blob_url: await this.storage.signedUrl(ref.fileKey, DOCUMENT_URL_TTL_SECONDS),
    };
  }

  async status(fileId: string, user: AuthenticatedUser): Promise<VerificationStatusDto> {
    const { ref, row } = await this.open(fileId, user);
    return {
      file_id: ref.id,
      task_id: row?.taskId ?? null,
      status: row?.status ?? 'NOT_STARTED',
      verification_status: row ? standing(row) : null,
      error: row?.error ?? null,
      updated_at: row?.updatedAt.toISOString() ?? null,
    };
  }

  async task(taskId: string, user: AuthenticatedUser) {
    const row = await this.db.documentVerification.findUnique({
      where: { taskId },
      include: WITH_DOCUMENT,
    });
    const ref = row ? refOf(row) : null;
    if (!row || !ref || !this.mayRead(ref, user)) throw DomainError.notFound('Task not found');
    const finished = row.status === DocumentVerificationStatus.COMPLETED;
    return {
      task_id: row.taskId,
      file_id: ref.id,
      status: row.status,
      result: finished
        ? {
            file_id: ref.id,
            verification_status: standing(row),
            automatic_status: row.result as Outcome | null,
          }
        : null,
      error: row.error,
      error_details: null,
    };
  }

  // ── Writing (admins) ───────────────────────────────────────────────────────

  /** Queues a document for reading and answers at once with the task to poll. */
  async submit(input: SubmitVerificationDto, user: AuthenticatedUser) {
    const { ref, row } = await this.open(input.file_id, user);
    if (!readableType(ref.fileType, ref.fileName)) {
      throw DomainError.unprocessable(
        ErrorCode.DOCUMENT_NOT_READABLE,
        'Only PDF, PNG, JPEG and WebP files can be checked automatically.',
        'file_id',
      );
    }
    if (row && ACTIVE.includes(row.status)) return this.queued(ref.id, row.taskId, row.status);
    const expected =
      normaliseLabel(input.document_type) ?? row?.expectedType ?? normaliseLabel(ref.askedFor);
    const taskId = await this.queueDocument(ref, expected, user.id);
    return this.queued(ref.id, taskId, DocumentVerificationStatus.PENDING);
  }

  /** The admin's word on a document. It stands whatever the reader finds, now or later. */
  async decide(fileId: string, input: DecideVerificationDto, user: AuthenticatedUser) {
    const { ref, row } = await this.open(fileId, user);
    const now = this.clock.now();
    const decision = {
      decision: input.decision,
      decisionNote: input.note?.trim() || null,
      decidedById: user.id,
      decidedAt: now,
      updatedAt: now,
    };
    if (row) {
      await this.db.documentVerification.update({ where: { id: row.id }, data: decision });
    } else {
      // Decided by hand without ever being read: recorded as a finished check with no reading.
      await this.db.documentVerification.create({
        data: {
          id: newId(),
          ...this.documentKey(ref),
          taskId: newId(),
          status: DocumentVerificationStatus.COMPLETED,
          expectedType: normaliseLabel(ref.askedFor),
          createdAt: now,
          queuedAt: now,
          finishedAt: now,
          ...decision,
        },
      });
    }
    this.logger.log({ fileId: ref.id, decision: input.decision }, 'Document decision recorded');
    return this.result(fileId, user);
  }

  /**
   * Records that a document is to be read, under a new task id, and queues it. Used by
   * `submit` and by the worker for documents the portal marked for a check.
   */
  async queueDocument(
    ref: DocumentRef,
    expectedType: string | null,
    requestedById: string | null,
  ): Promise<string> {
    const taskId = newId();
    const now = this.clock.now();
    const fresh = {
      taskId,
      status: DocumentVerificationStatus.PENDING,
      expectedType,
      requestedById,
      error: null,
      queuedAt: now,
      startedAt: null,
      finishedAt: null,
      updatedAt: now,
    };
    await this.db.documentVerification.upsert({
      where: this.documentKey(ref),
      create: { id: newId(), ...this.documentKey(ref), createdAt: now, ...fresh },
      update: fresh,
    });
    if (ref.source === 'application') {
      // The onboarding screens read the document's own status column.
      await this.db.applicationDocument.update({
        where: { id: ref.id },
        data: { ocrStatus: 'pending', ocrError: null },
      });
    }
    await this.enqueue([taskId]);
    return taskId;
  }

  /** A failure is logged, not thrown: the worker's sweep picks the task up. */
  async enqueue(taskIds: readonly string[]): Promise<void> {
    if (!taskIds.length) return;
    try {
      await this.queue.addBulk(
        taskIds.map((taskId) => ({
          name: JOB_READ_DOCUMENT,
          data: { taskId },
          opts: { ...READ_JOB_OPTIONS, jobId: taskId },
        })),
      );
    } catch (err) {
      this.logger.error({ err, count: taskIds.length }, 'Enqueue failed; the sweep will retry');
    }
  }

  // ── Access ─────────────────────────────────────────────────────────────────

  /**
   * The document and its check, if the caller may see it: an admin, or the person it belongs
   * to. Anyone else gets "not found", so document ids cannot be probed.
   */
  private async open(
    fileId: string,
    user: AuthenticatedUser,
  ): Promise<{ ref: DocumentRef; row: VerificationRow | null }> {
    const [application, student] = await Promise.all([
      this.db.applicationDocument.findUnique({
        where: { id: fileId },
        include: { application: APPLICATION },
      }),
      this.db.studentDocument.findUnique({ where: { id: fileId }, include: { student: OWNER } }),
    ]);
    const ref = application ? applicationRef(application) : student ? studentRef(student) : null;
    if (!ref || !this.mayRead(ref, user)) throw notFound();
    const row = await this.db.documentVerification.findUnique({
      where: this.documentKey(ref),
      include: WITH_DOCUMENT,
    });
    return { ref, row };
  }

  private mayRead(ref: DocumentRef, user: AuthenticatedUser): boolean {
    if (ADMIN_ROLES.includes(user.role)) return true;
    return ref.owner.userId
      ? ref.owner.userId === user.id
      : ref.owner.email.toLowerCase() === user.email.toLowerCase();
  }

  private visibleTo(user: AuthenticatedUser): Prisma.DocumentVerificationWhereInput {
    if (ADMIN_ROLES.includes(user.role)) return {};
    return {
      OR: [
        { studentDocument: { student: { userId: user.id } } },
        {
          applicationDocument: {
            application: { applicantEmail: { equals: user.email, mode: 'insensitive' } },
          },
        },
      ],
    };
  }

  private documentKey(ref: DocumentRef) {
    return ref.source === 'application'
      ? { applicationDocumentId: ref.id }
      : { studentDocumentId: ref.id };
  }

  // ── Presenting ─────────────────────────────────────────────────────────────

  private queued(fileId: string, taskId: string, status: DocumentVerificationStatus) {
    return {
      task_id: taskId,
      file_id: fileId,
      status,
      message: 'The document is being checked. This usually takes under a minute.',
    };
  }

  private summary(row: VerificationRow): VerificationDto {
    const ref = refOf(row);
    return {
      file_id: ref?.id ?? null,
      task_id: row.taskId,
      source: ref?.source ?? null,
      filename: ref?.fileName ?? null,
      file_type: ref?.fileType ?? null,
      document_type: row.expectedType,
      detected_type: row.detectedType,
      status: row.status,
      verification_status: standing(row),
      automatic_status: row.result as Outcome | null,
      reasons: (Array.isArray(row.reasons) ? row.reasons : []) as unknown as Reason[],
      confidence: row.confidence,
      signature_detected: row.signatureDetected,
      decision: row.decision
        ? {
            status: row.decision as Outcome,
            note: row.decisionNote,
            decided_by: row.decidedById,
            decided_at: row.decidedAt?.toISOString() ?? null,
          }
        : null,
      reader: row.reader,
      error: row.error,
      owner: ref
        ? {
            name: ref.owner.name,
            email: ref.owner.email,
            application_id: ref.owner.applicationId,
            student_id: ref.owner.studentId,
          }
        : null,
      uploaded_at: ref?.uploadedAt.toISOString() ?? null,
      created_at: row.createdAt.toISOString(),
      queued_at: row.queuedAt.toISOString(),
      processed_at: row.finishedAt?.toISOString() ?? null,
    };
  }

  sealExtracted(fields: Record<string, string | null>): string {
    return this.box.seal(JSON.stringify(fields));
  }

  private openExtracted(sealed: string | null): Record<string, string | null> | null {
    if (!sealed) return null;
    try {
      return JSON.parse(this.box.open(sealed)) as Record<string, string | null>;
    } catch {
      // A key that was rotated away: the reading is lost, the outcome is not.
      return null;
    }
  }
}
