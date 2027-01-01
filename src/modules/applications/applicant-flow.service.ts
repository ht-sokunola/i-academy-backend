import { Inject, Injectable } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { createHash, randomUUID } from 'node:crypto';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { sha256Hex } from '../../common/utils/crypto.util';
import { decodeUpload, DOCUMENT_TYPES, PDF_TYPES } from '../../common/utils/upload.util';
import { RateLimiterService } from '../../core/cache/rate-limiter.service';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { ObjectStorage } from '../../core/storage/object-storage';
import {
  ApplicationStatus,
  AssessmentSessionStatus,
  StudentStatus,
} from '../../generated/prisma/enums';
import { ApplicationMailer } from './application-mailer.service';
import {
  type ApplicationRow,
  ApplicationStore,
  FORM_UPLOAD_PREFIX,
  metadataOf,
} from './application-store.service';
import type { EmergencyContactDto, FormFileUploadDto, UploadFileDto } from './applications.dto';
import { documentFileName } from './document-names';

/** How an applicant shows the application is theirs. */
export interface Proof {
  email: string | undefined;
  user: AuthenticatedUser | null;
}

const MAX_ONBOARDING_DOCUMENTS = 20;
/** Files one application link may store: every field of a long form, replaced a few times. */
const MAX_FORM_FILES_PER_LINK = 30;
const TERMS_VERSION = '1.0';

const wrongStage = (message: string) => DomainError.conflict(ErrorCode.CONFLICT, message);
const noStudentRecord = () =>
  wrongStage('We could not find your student record. Please contact support.');

/** What an applicant does to their own application after it is in. */
@Injectable()
export class ApplicantFlowService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly store: ApplicationStore,
    private readonly mailer: ApplicationMailer,
    private readonly storage: ObjectStorage,
    private readonly rateLimiter: RateLimiterService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  private async presented(id: string) {
    return this.store.present(await this.store.find(id), 'applicant');
  }

  // ── Files for the application form ─────────────────────────────────────────

  /**
   * Stores a file chosen in the application form, before the application exists. The caller
   * holds a live application link or is an admin; the returned key is the field's answer.
   */
  async uploadFormFile(input: FormFileUploadDto, user: AuthenticatedUser | null) {
    const admin = user !== null && ADMIN_ROLES.includes(user.role);
    const link =
      !admin && input.nonceToken
        ? await this.db.applicationNonceToken.findFirst({
            where: {
              token: sha256Hex(input.nonceToken),
              usedAt: null,
              expiresAt: { gt: this.clock.now() },
            },
            select: { id: true, expiresAt: true },
          })
        : null;
    if (!admin && !link) {
      throw DomainError.unauthenticated('Open the link we emailed you to upload a file.');
    }
    const file = decodeUpload(
      { contentType: input.contentType ?? '', base64Data: input.base64Data },
      DOCUMENT_TYPES,
      'Upload a PDF, an image or an Office file.',
    );
    if (link) await this.countFormFile(link);
    const key = `${FORM_UPLOAD_PREFIX}${randomUUID()}.${file.extension}`;
    await this.storage.put(key, file.buffer, file.contentType);
    return { key };
  }

  /** Counted for as long as the link lives, and only for files that passed every check. */
  private async countFormFile(link: { id: string; expiresAt: Date }): Promise<void> {
    const lifetime = Math.ceil((link.expiresAt.getTime() - this.clock.now().getTime()) / 1000);
    const { allowed, retryAfterSeconds } = await this.rateLimiter.hit(
      `form-files:${link.id}`,
      MAX_FORM_FILES_PER_LINK,
      lifetime,
    );
    if (allowed) return;
    throw DomainError.tooMany(
      ErrorCode.RATE_LIMITED,
      'You have uploaded the most files this link allows. Ask for a new application link to upload more.',
      retryAfterSeconds,
    );
  }

  // ── Assessment ─────────────────────────────────────────────────────────────

  /**
   * Moves the application on once the entry test is in. Submitting the test already does this
   * part of the way, so the call is safe to repeat; it never stands in for taking the test.
   */
  async submitAssessment(id: string, proof: Proof) {
    await this.store.ownedBy(id, proof.email, proof.user);
    await this.markAssessmentSubmitted(id);
    return this.presented(id);
  }

  @Transactional()
  private async markAssessmentSubmitted(id: string): Promise<void> {
    const application = await this.store.lock(id);
    if (application.status === ApplicationStatus.AWAITING_ADMISSION) return;
    if (application.status === ApplicationStatus.ASSESSMENT_SCHEDULED) {
      const completed = await this.db.assessmentSession.count({
        where: { status: AssessmentSessionStatus.COMPLETED, assignment: { applicationId: id } },
      });
      if (completed === 0) throw wrongStage('Complete your assessment first.');
    } else if (application.status !== ApplicationStatus.ASSESSMENT_SUBMITTED) {
      throw wrongStage('Your application is not at the assessment stage.');
    }
    await this.db.application.update({
      where: { id },
      data: { status: ApplicationStatus.AWAITING_ADMISSION, reviewedAt: this.clock.now() },
    });
  }

  // ── Admission ──────────────────────────────────────────────────────────────

  async acceptAdmission(id: string, proof: Proof, termsAcceptedAt: string | undefined) {
    await this.store.ownedBy(id, proof.email, proof.user);
    const emailId = await this.accept(id, termsAcceptedAt);
    await this.mailer.dispatch([emailId]);
    return this.presented(id);
  }

  @Transactional()
  private async accept(id: string, termsAcceptedAt: string | undefined): Promise<string> {
    const application = await this.store.lock(id);
    this.assertOffered(application, 'accept');
    const metadata = metadataOf(application);
    const userId = metadata.userId;
    if (typeof userId !== 'string') {
      throw wrongStage('We could not find your account. Please contact support.');
    }
    if (await this.db.student.count({ where: { userId } })) {
      throw wrongStage('You are already registered as a student.');
    }

    const now = this.clock.now();
    await this.db.profile.upsert({
      where: { userId },
      create: { userId, firstName: application.firstName, lastName: application.lastName },
      update: {
        firstName: application.firstName || undefined,
        lastName: application.lastName || undefined,
      },
    });
    const student = await this.db.student.create({
      data: {
        userId,
        studentNumber: await this.nextStudentNumber(now),
        enrollmentDate: now,
        status: StudentStatus.ONBOARDING,
        cohortId: application.cohortId,
        trackId: application.trackId,
        // Which application this student came from, so the two never need matching by email.
        applicationId: application.id,
      },
    });
    await this.db.application.update({
      where: { id },
      data: {
        status: ApplicationStatus.ADMISSION_ACCEPTED,
        metadata: {
          ...metadata,
          studentId: student.id,
          admissionAcceptedAt: now.toISOString(),
          termsAcceptedAt: termsAcceptedAt ?? now.toISOString(),
          termsAcceptedVersion: TERMS_VERSION,
        },
      },
    });
    return this.mailer.queueOnboarding(application, userId);
  }

  /** `HTA/<year>/<six digits>`, counted up within the year. One caller at a time takes a number. */
  private async nextStudentNumber(now: Date): Promise<string> {
    await this.db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('students:number'))`;
    const prefix = `HTA/${now.getUTCFullYear()}/`;
    const last = await this.db.student.findFirst({
      where: { studentNumber: { startsWith: prefix } },
      orderBy: { studentNumber: 'desc' },
      select: { studentNumber: true },
    });
    const previous = last ? Number.parseInt(last.studentNumber.slice(prefix.length), 10) : 0;
    return `${prefix}${String((Number.isNaN(previous) ? 0 : previous) + 1).padStart(6, '0')}`;
  }

  async declineAdmission(id: string, proof: Proof) {
    await this.store.ownedBy(id, proof.email, proof.user);
    await this.decline(id);
    return this.presented(id);
  }

  @Transactional()
  private async decline(id: string): Promise<void> {
    const application = await this.store.lock(id);
    this.assertOffered(application, 'decline');
    await this.db.application.update({
      where: { id },
      data: {
        status: ApplicationStatus.ADMISSION_REJECTED,
        metadata: {
          ...metadataOf(application),
          admissionDeclinedAt: this.clock.now().toISOString(),
        },
      },
    });
  }

  private assertOffered(application: ApplicationRow, action: 'accept' | 'decline'): void {
    const offered =
      application.status === ApplicationStatus.ADMISSION_OFFERED ||
      application.status === ApplicationStatus.APPROVED;
    if (!offered) throw wrongStage(`There is no admission offer to ${action}.`);
  }

  // ── Onboarding ─────────────────────────────────────────────────────────────

  async submitOnboarding(id: string, proof: Proof, contacts: EmergencyContactDto[]) {
    await this.store.ownedBy(id, proof.email, proof.user);
    const emailId = await this.completeOnboarding(id, contacts);
    await this.mailer.dispatch([emailId]);
    return this.presented(id);
  }

  @Transactional()
  private async completeOnboarding(id: string, contacts: EmergencyContactDto[]): Promise<string> {
    const application = await this.store.lock(id);
    this.assertAccepted(application);
    const metadata = metadataOf(application);
    if (metadata.onboardingCompleted) {
      throw wrongStage('Onboarding has already been submitted.');
    }
    const studentId = metadata.studentId;
    if (typeof studentId !== 'string') throw noStudentRecord();

    const now = this.clock.now();
    await this.db.emergencyContact.createMany({
      data: contacts.map((contact) => ({ studentId, ...contact })),
    });
    await this.db.student.updateMany({
      where: { id: studentId, status: StudentStatus.ONBOARDING },
      data: { status: StudentStatus.ONBOARDING_SUBMITTED },
    });
    await this.db.application.update({
      where: { id },
      data: {
        metadata: {
          ...metadata,
          onboardingCompleted: true,
          onboardingSubmittedAt: now.toISOString(),
          emergencyContactCount: contacts.length,
        },
      },
    });
    // Received, not complete: nothing has been reviewed yet (decision 41).
    return this.mailer.queueOnboardingReceived(application, {
      documents: application.documents.filter((doc) => doc.reviewStatus !== null).length,
    });
  }

  /**
   * A PDF the applicant must provide. It waits for the document check and an admin's review.
   *
   * One waiting file per kind (decision 42): a new upload of a kind takes the place of the
   * applicant's earlier file of that kind that nobody has reviewed yet, so sending the form
   * again cannot pile up copies. A reviewed file, approved or rejected, is history and is
   * kept. Sending the very same file again changes nothing at all.
   */
  async uploadOnboardingDocument(id: string, proof: Proof, input: UploadFileDto) {
    // An admin may send one in for a student who cannot (decision 45). It is reviewed like any
    // other: helping with the upload is the only way past a missing document.
    const helper = proof.user && ADMIN_ROLES.includes(proof.user.role) ? proof.user : null;
    const application = helper
      ? await this.store.find(id)
      : await this.store.ownedBy(id, proof.email, proof.user);
    this.assertAccepted(application);
    const named = input.fileName.toLowerCase().endsWith('.pdf');
    const file = decodeUpload(
      {
        contentType: input.contentType || (named ? 'application/pdf' : ''),
        base64Data: input.base64Data,
      },
      PDF_TYPES,
      'Only PDF files are accepted for onboarding documents.',
    );
    const now = this.clock.now();
    const kind = input.metadata?.type;
    const fileName = documentFileName(application, kind, input.fileName, now);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const same = application.documents.find(
      (doc) =>
        doc.reviewStatus === 'pending' &&
        sameKind(doc, kind, fileName) &&
        metadataOf({ metadata: doc.ocrMetadata }).sha256 === sha256,
    );
    // The same file for the same kind is already waiting: a retry, not a new document.
    if (same) return this.presented(id);

    const key = `applications/${id}/onboarding/${randomUUID()}-${fileName}`;
    await this.storage.put(key, file.buffer, file.contentType);
    let replaced: string[];
    try {
      replaced = await this.storeOnboardingDocument(id, kind, {
        fileKey: key,
        fileName,
        fileType: file.contentType,
        uploadedAt: now,
        sha256,
        uploadedBy: helper?.id,
      });
    } catch (error) {
      await this.storage.delete(key);
      throw error;
    }
    // After the rows are gone for good; a file left behind by a failure here is only clutter.
    await Promise.all(replaced.map((fileKey) => this.storage.delete(fileKey)));
    return this.presented(id);
  }

  /** Swaps the new file in for the unreviewed ones of its kind. Returns the files replaced. */
  @Transactional()
  private async storeOnboardingDocument(
    id: string,
    kind: string | undefined,
    file: {
      fileKey: string;
      fileName: string;
      fileType: string;
      uploadedAt: Date;
      sha256: string;
      /** The admin who sent it in for the student, when one did. */
      uploadedBy?: string;
    },
  ): Promise<string[]> {
    // Two uploads of one kind wait for each other, so each sees the other's file.
    const application = await this.store.lock(id);
    const replaced = application.documents.filter(
      (doc) =>
        // An applicant removes a rejected file themselves; an admin's upload stands in for it.
        (doc.reviewStatus === 'pending' || (file.uploadedBy && doc.reviewStatus === 'rejected')) &&
        sameKind(doc, kind, file.fileName),
    );
    const onboarding = application.documents.filter((doc) => doc.reviewStatus !== null);
    if (onboarding.length - replaced.length >= MAX_ONBOARDING_DOCUMENTS) {
      throw wrongStage('You have uploaded the most documents allowed. Remove one first.');
    }
    if (replaced.length) {
      await this.db.applicationDocument.deleteMany({
        where: { id: { in: replaced.map((doc) => doc.id) }, applicationId: id },
      });
    }
    await this.db.applicationDocument.create({
      data: {
        applicationId: id,
        fileKey: file.fileKey,
        fileName: file.fileName,
        fileType: file.fileType,
        uploadedAt: file.uploadedAt,
        // Picked up by the document check, which reads the file and compares it to this kind.
        ocrStatus: 'pending',
        // The digest is how a repeated upload of the same file is recognised.
        ocrMetadata: {
          ...(kind ? { expectedType: kind } : {}),
          sha256: file.sha256,
          ...(file.uploadedBy ? { uploadedBy: file.uploadedBy } : {}),
        },
        reviewStatus: 'pending',
      },
    });
    return replaced.map((doc) => doc.fileKey);
  }

  /** Removes a rejected document so a replacement can be uploaded. */
  async deleteRejectedDocument(id: string, documentId: string, proof: Proof) {
    const application = await this.store.ownedBy(id, proof.email, proof.user);
    const document = application.documents.find((doc) => doc.id === documentId);
    if (!document) throw DomainError.notFound('Document not found on this application');
    if (document.reviewStatus !== 'rejected') {
      throw wrongStage('Only a rejected document can be removed.');
    }
    await this.db.applicationDocument.delete({ where: { id: documentId } });
    await this.storage.delete(document.fileKey);
    return this.presented(id);
  }

  async resubmitOnboarding(id: string, proof: Proof) {
    await this.store.ownedBy(id, proof.email, proof.user);
    await this.resubmit(id);
    return this.presented(id);
  }

  @Transactional()
  private async resubmit(id: string): Promise<void> {
    const application = await this.store.lock(id);
    const metadata = metadataOf(application);
    const studentId = metadata.studentId;
    if (typeof studentId !== 'string') throw noStudentRecord();
    const waiting = application.documents.filter((doc) => doc.reviewStatus === 'rejected').length;
    if (waiting > 0) {
      throw wrongStage(
        `${waiting} rejected document${waiting === 1 ? '' : 's'} still need${waiting === 1 ? 's' : ''} to be replaced.`,
      );
    }
    const moved = await this.db.student.updateMany({
      where: { id: studentId, status: StudentStatus.ONBOARDING_REJECTED },
      data: { status: StudentStatus.ONBOARDING_SUBMITTED },
    });
    if (moved.count !== 1) throw wrongStage('There is nothing to resubmit.');
    await this.db.application.update({
      where: { id },
      data: {
        metadata: {
          ...metadata,
          onboardingCompleted: true,
          onboardingResubmittedAt: this.clock.now().toISOString(),
        },
      },
    });
  }

  private assertAccepted(application: ApplicationRow): void {
    if (application.status !== ApplicationStatus.ADMISSION_ACCEPTED) {
      throw wrongStage('Accept your admission offer before onboarding.');
    }
  }
}

/**
 * Whether a stored onboarding document is of the kind now being uploaded. The kind is the label
 * the applicant's form sent ("passport"), kept as `expectedType`; a file sent with no label is
 * matched by the name it was stored under, which starts with whose it is and what it is.
 */
function sameKind(
  doc: { fileName: string; ocrMetadata: unknown },
  kind: string | undefined,
  newFileName: string,
): boolean {
  const expected = metadataOf({ metadata: doc.ocrMetadata }).expectedType;
  const labelled = typeof expected === 'string' && expected !== '';
  // The document check may rewrite the label ("degree-certificate" as "degree_certificate").
  const label = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  if (kind) return labelled && label(expected) === label(kind);
  if (labelled) return false;
  // `owner_what_when.ext`: everything before the timestamp names the person and the document.
  const stem = (name: string) => name.slice(0, name.lastIndexOf('_'));
  return stem(doc.fileName) === stem(newFileName);
}
