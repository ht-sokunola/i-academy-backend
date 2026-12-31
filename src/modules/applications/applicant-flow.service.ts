import { Inject, Injectable } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { randomUUID } from 'node:crypto';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { sha256Hex } from '../../common/utils/crypto.util';
import { decodeUpload, DOCUMENT_TYPES, PDF_TYPES } from '../../common/utils/upload.util';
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
    if (!admin) {
      const live = input.nonceToken
        ? await this.db.applicationNonceToken.count({
            where: {
              token: sha256Hex(input.nonceToken),
              usedAt: null,
              expiresAt: { gt: this.clock.now() },
            },
          })
        : 0;
      if (live !== 1) {
        throw DomainError.unauthenticated('Open the link we emailed you to upload a file.');
      }
    }
    const file = decodeUpload(
      { contentType: input.contentType ?? '', base64Data: input.base64Data },
      DOCUMENT_TYPES,
      'Upload a PDF, an image or an Office file.',
    );
    const key = `${FORM_UPLOAD_PREFIX}${randomUUID()}.${file.extension}`;
    await this.storage.put(key, file.buffer, file.contentType);
    return { key };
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
    return this.mailer.queueOnboardingComplete(application);
  }

  /** A PDF the applicant must provide. It waits for the document check and an admin's review. */
  async uploadOnboardingDocument(id: string, proof: Proof, input: UploadFileDto) {
    const application = await this.store.ownedBy(id, proof.email, proof.user);
    this.assertAccepted(application);
    const onboarding = application.documents.filter((doc) => doc.reviewStatus !== null);
    if (onboarding.length >= MAX_ONBOARDING_DOCUMENTS) {
      throw wrongStage('You have uploaded the most documents allowed. Remove one first.');
    }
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
    const key = `applications/${id}/onboarding/${randomUUID()}-${fileName}`;
    await this.storage.put(key, file.buffer, file.contentType);
    try {
      await this.db.applicationDocument.create({
        data: {
          applicationId: id,
          fileKey: key,
          fileName,
          fileType: file.contentType,
          uploadedAt: now,
          // Picked up by the document check, which reads the file and compares it to this kind.
          ocrStatus: 'pending',
          ocrMetadata: kind ? { expectedType: kind } : undefined,
          reviewStatus: 'pending',
        },
      });
    } catch (error) {
      await this.storage.delete(key);
      throw error;
    }
    return this.presented(id);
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
