import { Inject, Injectable, Logger } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { contentMatchesType } from '../../common/utils/upload.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { ObjectStorage } from '../../core/storage/object-storage';
import { DocumentVerificationStatus } from '../../generated/prisma/enums';
import { MAX_READ_BYTES } from './documents.constants';
import {
  type DocumentRef,
  DocumentsService,
  readableType,
  refOf,
  WITH_DOCUMENT,
} from './documents.service';
import {
  DocumentReader,
  DocumentReadError,
  type DocumentReading,
  normaliseLabel,
} from './reader/document-reader';
import { assess, type Assessment, type Subject } from './verification-rules';

const day = (date: Date | null | undefined) => (date ? date.toISOString().slice(0, 10) : null);

/**
 * Runs one check: fetches the file, has it read, compares the reading with the person's record
 * and stores the outcome. Called by the worker; safe to call again for the same task. Nothing
 * read from a document is ever logged: log lines carry ids, outcomes and reason codes only.
 */
@Injectable()
export class DocumentVerificationRunner extends PrismaRepository {
  private readonly logger = new Logger(DocumentVerificationRunner.name);

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly reader: DocumentReader,
    private readonly storage: ObjectStorage,
    private readonly documents: DocumentsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  /**
   * @param finalAttempt when false, a failure that might pass next time is rethrown so the
   * queue retries; when true it is recorded as the task's failure.
   */
  async run(taskId: string, finalAttempt: boolean): Promise<'done' | 'failed' | 'skipped'> {
    const row = await this.db.documentVerification.findUnique({
      where: { taskId },
      include: WITH_DOCUMENT,
    });
    const ref = row ? refOf(row) : null;
    if (
      !row ||
      !ref ||
      row.status === DocumentVerificationStatus.COMPLETED ||
      row.status === DocumentVerificationStatus.FAILED
    ) {
      return 'skipped';
    }
    const now = this.clock.now();
    await this.db.documentVerification.updateMany({
      where: { id: row.id, taskId },
      data: { status: DocumentVerificationStatus.PROCESSING, startedAt: now, updatedAt: now },
    });

    let reading: DocumentReading;
    try {
      reading = await this.read(ref, row.expectedType);
    } catch (err) {
      const failure =
        err instanceof DocumentReadError
          ? err
          : new DocumentReadError('Reading the document failed unexpectedly.', true);
      // The message is ours and the reader's errors never quote the document.
      this.logger.warn(
        { taskId, reason: failure.message, retryable: failure.retryable },
        'Document read failed',
      );
      if (failure.retryable && !finalAttempt) throw failure;
      await this.fail(row.id, taskId, ref, failure.message);
      return 'failed';
    }

    const assessment = assess(
      reading,
      await this.subjectOf(ref),
      row.expectedType,
      day(this.clock.now()) as string,
    );
    await this.store(row.id, taskId, ref, row.expectedType, reading, assessment);
    this.logger.log(
      { taskId, outcome: assessment.outcome, reasons: assessment.reasons.map((r) => r.code) },
      'Document checked',
    );
    return 'done';
  }

  /** Only a PDF or image within the size limit, and really of the type it claims, is sent. */
  private async read(ref: DocumentRef, expectedType: string | null): Promise<DocumentReading> {
    const contentType = readableType(ref.fileType, ref.fileName);
    if (!contentType) {
      throw new DocumentReadError('This kind of file cannot be read automatically.', false);
    }
    let bytes: Buffer;
    try {
      bytes = await this.storage.get(ref.fileKey);
    } catch {
      throw new DocumentReadError('The file could not be fetched from storage.', true);
    }
    if (!bytes.length || bytes.length > MAX_READ_BYTES) {
      throw new DocumentReadError('The file is empty or too large to be read.', false);
    }
    if (!contentMatchesType(bytes, contentType)) {
      throw new DocumentReadError('The file is not the type it claims to be.', false);
    }
    return this.reader.read({ bytes, contentType, fileName: ref.fileName, expectedType });
  }

  /** The name, and date of birth when the portal has one, to hold the document against. */
  private async subjectOf(ref: DocumentRef): Promise<Subject> {
    if (ref.source === 'student') {
      const student = await this.db.student.findUnique({
        where: { id: ref.owner.studentId as string },
        select: { user: { select: { profile: true } } },
      });
      const profile = student?.user.profile;
      return {
        firstName: profile?.firstName ?? '',
        lastName: profile?.lastName ?? '',
        dateOfBirth: day(profile?.dateOfBirth),
      };
    }
    const [application, account] = await Promise.all([
      this.db.application.findUnique({
        where: { id: ref.owner.applicationId as string },
        select: { firstName: true, lastName: true },
      }),
      this.db.user.findFirst({
        where: { email: { equals: ref.owner.email, mode: 'insensitive' } },
        select: { profile: { select: { dateOfBirth: true } } },
      }),
    ]);
    return {
      firstName: application?.firstName ?? '',
      lastName: application?.lastName ?? '',
      dateOfBirth: day(account?.profile?.dateOfBirth),
    };
  }

  @Transactional()
  private async store(
    id: string,
    taskId: string,
    ref: DocumentRef,
    expectedType: string | null,
    reading: DocumentReading,
    assessment: Assessment,
  ): Promise<void> {
    const now = this.clock.now();
    // The task id is part of the match: a check that was asked for again mid-read is dropped.
    const { count } = await this.db.documentVerification.updateMany({
      where: { id, taskId },
      data: {
        status: DocumentVerificationStatus.COMPLETED,
        detectedType: reading.documentType,
        confidence: reading.confidence,
        signatureDetected: reading.signed,
        extractedEnc: this.documents.sealExtracted({
          full_name: reading.fullName,
          date_of_birth: reading.dateOfBirth,
          document_number: reading.documentNumber,
          issuing_body: reading.issuingBody,
          issue_date: reading.issueDate,
          expiry_date: reading.expiryDate,
        }),
        result: assessment.outcome,
        reasons: assessment.reasons.map((reason) => ({ ...reason })),
        reader: this.reader.name,
        error: null,
        finishedAt: now,
        updatedAt: now,
      },
    });
    if (!count || ref.source !== 'application') return;
    // The onboarding screens read these columns on the document itself.
    const current = await this.db.applicationDocument.findUnique({
      where: { id: ref.id },
      select: { ocrMetadata: true },
    });
    const kept =
      current?.ocrMetadata && typeof current.ocrMetadata === 'object'
        ? (current.ocrMetadata as Record<string, unknown>)
        : {};
    await this.db.applicationDocument.update({
      where: { id: ref.id },
      data: {
        ocrStatus: 'completed',
        ocrError: null,
        ocrProcessedAt: now,
        classifiedType: reading.documentType,
        classificationConf: reading.confidence,
        signatureDetected: reading.signed,
        ocrMetadata: {
          ...kept,
          expectedType: normaliseLabel(expectedType) ?? kept.expectedType ?? null,
          typeMismatch: assessment.typeMismatch,
          provider: this.reader.name,
        },
      },
    });
  }

  @Transactional()
  private async fail(id: string, taskId: string, ref: DocumentRef, reason: string): Promise<void> {
    const now = this.clock.now();
    const { count } = await this.db.documentVerification.updateMany({
      where: { id, taskId },
      data: {
        status: DocumentVerificationStatus.FAILED,
        // Unread is not rejected: a person has to look.
        result: 'needs_review',
        reasons: [{ code: 'not_read', message: 'The document could not be read automatically.' }],
        detectedType: null,
        confidence: null,
        signatureDetected: null,
        extractedEnc: null,
        reader: this.reader.name,
        error: reason.slice(0, 500),
        finishedAt: now,
        updatedAt: now,
      },
    });
    if (!count || ref.source !== 'application') return;
    await this.db.applicationDocument.update({
      where: { id: ref.id },
      data: { ocrStatus: 'failed', ocrError: reason.slice(0, 500), ocrProcessedAt: now },
    });
  }

  /** Requests that were recorded but never reached the queue. */
  async findUnqueued(olderThan: Date, limit: number): Promise<string[]> {
    const rows = await this.db.documentVerification.findMany({
      where: { status: DocumentVerificationStatus.PENDING, queuedAt: { lt: olderThan } },
      select: { taskId: true },
      orderBy: { queuedAt: 'asc' },
      take: limit,
    });
    return rows.map((row) => row.taskId);
  }

  /**
   * Queues application documents the portal marked for a check (`ocr_status = 'pending'`, set
   * at upload and by "Run document verification") that have no check under way. Only called
   * when `DOCUMENT_VERIFICATION_AUTO` is on.
   */
  async queueMarked(limit: number): Promise<number> {
    const marked = await this.db.applicationDocument.findMany({
      where: {
        ocrStatus: 'pending',
        OR: [
          { verification: null },
          {
            verification: {
              status: {
                in: [DocumentVerificationStatus.COMPLETED, DocumentVerificationStatus.FAILED],
              },
            },
          },
        ],
      },
      include: WITH_DOCUMENT.applicationDocument.include,
      orderBy: { uploadedAt: 'asc' },
      take: limit,
    });
    for (const doc of marked) {
      const asked = (doc.ocrMetadata as { expectedType?: unknown } | null)?.expectedType;
      await this.documents.queueDocument(
        {
          source: 'application',
          id: doc.id,
          fileKey: doc.fileKey,
          fileName: doc.fileName,
          fileType: doc.fileType,
          uploadedAt: doc.uploadedAt,
          askedFor: typeof asked === 'string' ? asked : null,
          owner: {
            name: '',
            email: doc.application.applicantEmail,
            userId: null,
            applicationId: doc.application.id,
            studentId: null,
          },
        },
        normaliseLabel(typeof asked === 'string' ? asked : null),
        null,
      );
    }
    return marked.length;
  }
}
