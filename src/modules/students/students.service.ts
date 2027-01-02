import { Inject, Injectable } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { escapeHtml } from '../../common/utils/html.util';
import {
  contentMatchesType,
  decodeUpload,
  DOCUMENT_TYPES,
  IMAGE_TYPES,
  MAX_FILE_BYTES,
  MAX_FILE_LABEL,
} from '../../common/utils/upload.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { DOCUMENT_URL_TTL_SECONDS, ObjectStorage } from '../../core/storage/object-storage';
import type { Prisma } from '../../generated/prisma/client';
import { ApplicationStatus, Role, StudentStatus, UserStatus } from '../../generated/prisma/enums';
import type { ReviewStatus } from '../applications/applications.dto';
import { documentFileName } from '../applications/document-names';
import { checkEnrolment, enrolmentBlockedMessage } from '../applications/onboarding-documents';
import { isAssessmentEligible } from '../assessments/eligibility';
import { SessionsService } from '../assessments/sessions.service';
import { NO_PASSWORD } from '../identity/password-hasher.service';
import { MeetingAttendance } from '../meetings/meeting-attendance.service';
import type { StudentDto } from './students.responses';
import { AtRiskService } from './at-risk.service';
import { StudentAccess, type StudentRelation, taughtBy } from './student-access.service';
import { StudentMailer } from './student-mailer.service';
import { studentSummaryInclude, StudentSummaryService } from './student-summary.service';
import type {
  CreateStudentDto,
  ExportStudentsQueryDto,
  ImportedStudentDto,
  ImportStudentsDto,
  ListAtRiskStudentsQueryDto,
  ListStudentsQueryDto,
  StudentContactDto,
  UpdateStudentDto,
  UploadStudentDocumentDto,
} from './students.dto';

const detailInclude = {
  ...studentSummaryInclude,
  emergencyContacts: { orderBy: { name: 'asc' } },
  documents: { orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }] },
} satisfies Prisma.StudentInclude;

const ANYONE_CLOSE: StudentRelation[] = ['admin', 'teacher', 'self'];
const OWNER: StudentRelation[] = ['admin', 'self'];
const ADMIN: StudentRelation[] = ['admin'];
/** Statuses that say the onboarding documents are in order. */
const NEEDS_DOCUMENTS = new Set<StudentStatus>([
  StudentStatus.ONBOARDING_ACCEPTED,
  StudentStatus.ENROLLED,
]);
const MAX_DOCUMENTS = 30;
/** The most rows one export returns. Beyond it the caller is told to narrow the filters. */
export const EXPORT_LIMIT = 5000;
const oneDecimal = (value: number) => Math.round(value * 10) / 10;

const contactRows = (studentId: string, contacts: StudentContactDto[]) =>
  contacts.map((contact) => ({
    studentId,
    name: contact.name,
    relationship: contact.relationship,
    phone: contact.phone,
    email: contact.email ?? '',
    address: contact.address ?? '',
  }));

@Injectable()
export class StudentsService extends PrismaRepository {
  private idCardTemplate: string | null = null;

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly access: StudentAccess,
    private readonly summary: StudentSummaryService,
    private readonly storage: ObjectStorage,
    private readonly attendance: MeetingAttendance,
    private readonly risk: AtRiskService,
    private readonly mailer: StudentMailer,
    private readonly assessmentSessions: SessionsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  // ── Reading ────────────────────────────────────────────────────────────────

  /** Admins see every student; trainers and tutors the students on tracks they teach. */
  async list(query: ListStudentsQueryDto, user: AuthenticatedUser) {
    const { placed, matching } = this.filters(query, user);
    const records = { enrollment: { student: placed } };
    const [result, atRisk, counts, people, scores] = await Promise.all([
      this.summary.list(matching, query),
      // For the same students as `stats`: whatever status or search the list is narrowed to.
      this.risk.count(placed),
      // How many students are at each status, whatever status the list is filtered to.
      this.db.student.groupBy({ by: ['status'], where: placed, _count: { _all: true } }),
      this.db.student.findMany({ where: placed, select: { userId: true } }),
      this.db.progressSnapshot.aggregate({
        where: records,
        _avg: { score: true },
        _count: { score: true },
      }),
    ]);
    // Attendance is what the meetings recorded: these students' marked places at meetings
    // that have ended, and how many of those they were present for.
    const { attended, marked: sessions } = await this.attendance.totals(
      people.map((person) => person.userId),
    );
    return {
      ...result,
      stats: Object.fromEntries(counts.map((row) => [row.status, row._count._all])),
      atRisk,
      // For the same students as `stats`. A figure is null when nothing has been recorded,
      // so "no records" is never shown as 0%.
      averages: {
        attendanceRate: sessions ? oneDecimal((attended / sessions) * 100) : null,
        attendanceRecords: sessions,
        averageScore: scores._avg.score === null ? null : oneDecimal(scores._avg.score),
        scoreRecords: scores._count.score,
      },
    };
  }

  /**
   * Every student the list would show for these filters, as flat rows for a spreadsheet. The
   * same scope as the list. At most `EXPORT_LIMIT` rows, newest first; `truncated` says when
   * there were more, so the caller can tell the person to narrow the filters.
   */
  async export(query: ExportStudentsQueryDto, user: AuthenticatedUser) {
    const { matching } = this.filters(query, user);
    const { rows, total } = await this.summary.exportRows(matching, EXPORT_LIMIT);
    return { students: rows, total, limit: EXPORT_LIMIT, truncated: total > rows.length };
  }

  /**
   * The at-risk students (see `AtRiskService` for the definition) in the caller's scope, with
   * the list's cohort, track and search filters. Each comes with the reasons and their figures.
   */
  atRisk(query: ListAtRiskStudentsQueryDto, user: AuthenticatedUser) {
    return this.risk.list(this.filters(query, user).matching, query);
  }

  /**
   * `placed` is the caller's scope narrowed to a cohort and track; `matching` adds the status
   * and the search. The list and the export share them so they can never disagree.
   */
  private filters(query: ExportStudentsQueryDto, user: AuthenticatedUser) {
    const scope = ADMIN_ROLES.includes(user.role) ? {} : taughtBy(user.id);
    const placed: Prisma.StudentWhereInput = {
      AND: [scope],
      ...(query.cohortId ? { cohortId: query.cohortId } : {}),
      ...(query.trackId ? { trackId: query.trackId } : {}),
    };
    const search = query.search;
    const matching: Prisma.StudentWhereInput = {
      ...placed,
      ...(query.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              { studentNumber: { contains: search, mode: 'insensitive' } },
              { user: { email: { contains: search, mode: 'insensitive' } } },
              { user: { profile: { firstName: { contains: search, mode: 'insensitive' } } } },
              { user: { profile: { lastName: { contains: search, mode: 'insensitive' } } } },
            ],
          }
        : {}),
    };
    return { placed, matching };
  }

  async get(idOrUserId: string, user: AuthenticatedUser) {
    const { student, relation } = await this.access.open(idOrUserId, user, ANYONE_CLOSE);
    return this.detail(student.id, relation);
  }

  /** Identity documents go to the student and to admins, not to their teachers. */
  private async detail(id: string, relation: StudentRelation): Promise<StudentDto> {
    const row = await this.db.student.findUniqueOrThrow({ where: { id }, include: detailInclude });
    const application = relation === 'teacher' ? null : await this.applicationOf(row);
    return {
      ...(await this.summary.present(row)),
      graduationDate: row.graduationDate?.toISOString() ?? null,
      extras: row.extras as Record<string, unknown> | null,
      // The application this student came from, for admins and the student. Teachers see the
      // student, not their application.
      applicationId: relation === 'teacher' ? null : row.applicationId,
      emergencyContacts: row.emergencyContacts.map((contact) => ({
        id: contact.id,
        name: contact.name,
        relationship: contact.relationship,
        phone: contact.phone,
        email: contact.email || null,
        address: contact.address || null,
      })),
      documents:
        relation === 'teacher'
          ? []
          : await Promise.all(
              row.documents.map(async (doc) => ({
                id: doc.id,
                fileKey: doc.fileKey,
                fileName: doc.fileName,
                fileType: doc.fileType,
                uploadedAt: doc.uploadedAt.toISOString(),
                url: await this.storage.signedUrl(doc.fileKey, DOCUMENT_URL_TTL_SECONDS),
              })),
            ),
      // What the student sent in during onboarding. These are kept on their application, not
      // in `documents` above, so they are listed apart, each with the admin's review of it.
      onboardingDocuments: await Promise.all(
        (application?.documents ?? [])
          .filter((doc) => doc.reviewStatus !== null)
          .map(async (doc) => ({
            id: doc.id,
            fileName: doc.fileName,
            fileType: doc.fileType,
            documentType: expectedTypeOf(doc),
            uploadedAt: doc.uploadedAt.toISOString(),
            url: await this.storage.signedUrl(doc.fileKey, DOCUMENT_URL_TTL_SECONDS),
            reviewStatus: doc.reviewStatus as ReviewStatus | null,
            reviewedAt: doc.reviewedAt?.toISOString() ?? null,
            rejectionReason: doc.rejectionReason,
            automaticCheckStatus: doc.ocrStatus,
          })),
      ),
    };
  }

  async enrollments(idOrUserId: string, user: AuthenticatedUser) {
    const { student } = await this.access.open(idOrUserId, user, ANYONE_CLOSE);
    const rows = await this.db.enrollment.findMany({
      where: { studentId: student.id },
      include: {
        course: { select: { id: true, code: true, title: true } },
        progress: { orderBy: { recordedAt: 'desc' } },
      },
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      course: row.course,
      status: row.status,
      startDate: row.startDate.toISOString(),
      completionDate: row.completionDate?.toISOString() ?? null,
      progress: row.progress.map((item) => ({
        id: item.id,
        milestone: item.milestone,
        status: item.status,
        score: item.score,
        recordedAt: item.recordedAt.toISOString(),
      })),
    }));
  }

  // ── Creating and changing ──────────────────────────────────────────────────

  async create(input: CreateStudentDto) {
    const { id, emailIds } = await this.insert(input);
    await this.mailer.dispatch(emailIds);
    return this.detail(id, 'admin');
  }

  @Transactional()
  private async insert(input: CreateStudentDto): Promise<{ id: string; emailIds: string[] }> {
    const user = await this.db.user.findUnique({
      where: { id: input.userId },
      select: { student: { select: { id: true } } },
    });
    if (!user) throw DomainError.validation('userId', 'That user does not exist.');
    if (user.student) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        'This user already has a student record.',
        'userId',
      );
    }
    await this.assertNumberFree(input.studentNumber);
    await this.assertPlacement(input.cohortId ?? null, input.trackId ?? null);
    const status = input.status ?? StudentStatus.ENROLLED;
    if (NEEDS_DOCUMENTS.has(status)) await this.assertNotApplying(input.userId);
    const student = await this.db.student.create({
      data: {
        userId: input.userId,
        studentNumber: input.studentNumber,
        enrollmentDate: input.enrollmentDate,
        status,
        cohortId: input.cohortId ?? null,
        trackId: input.trackId ?? null,
        graduationDate: input.graduationDate ?? null,
        extras: input.extras as Prisma.InputJsonValue | undefined,
      },
    });
    if (input.emergencyContacts?.length) {
      await this.db.emergencyContact.createMany({
        data: contactRows(student.id, input.emergencyContacts),
      });
    }
    const emailIds = student.status === StudentStatus.ENROLLED ? await this.enrolled(student) : [];
    return { id: student.id, emailIds };
  }

  /** An admin may change anything. A student may change their own emergency contacts, nothing else. */
  async update(idOrUserId: string, input: UpdateStudentDto, user: AuthenticatedUser) {
    const { student, relation } = await this.access.open(idOrUserId, user, OWNER);
    if (relation === 'self') {
      const others = Object.entries(input).filter(
        ([key, value]) => key !== 'emergencyContacts' && value !== undefined,
      );
      if (others.length) {
        throw DomainError.forbidden('You can change your emergency contacts only.');
      }
    }
    await this.mailer.dispatch(await this.change(student.id, input));
    return this.detail(student.id, relation);
  }

  /** Returns the emails to hand to the worker once the change is committed. */
  @Transactional()
  private async change(id: string, input: UpdateStudentDto): Promise<string[]> {
    // Two requests changing one student wait for each other, so each sees the other's status.
    await this.db.$queryRaw`SELECT id FROM students WHERE id = ${id}::uuid FOR UPDATE`;
    const current = await this.db.student.findUniqueOrThrow({ where: { id } });
    if (input.studentNumber && input.studentNumber !== current.studentNumber) {
      await this.assertNumberFree(input.studentNumber);
    }
    if (input.cohortId || input.trackId) {
      await this.assertPlacement(
        input.cohortId ?? current.cohortId,
        input.trackId ?? current.trackId,
      );
    }
    const status = input.status;
    if (status && status !== current.status && NEEDS_DOCUMENTS.has(status)) {
      await this.assertDocumentsApproved({
        ...current,
        trackId: input.trackId ?? current.trackId,
      });
    }
    await this.db.student.update({
      where: { id },
      data: {
        studentNumber: input.studentNumber,
        enrollmentDate: input.enrollmentDate,
        status: input.status,
        cohortId: input.cohortId,
        trackId: input.trackId,
        graduationDate: input.graduationDate,
        extras: input.extras === null ? {} : (input.extras as Prisma.InputJsonValue | undefined),
      },
    });
    if (input.emergencyContacts) {
      await this.db.emergencyContact.deleteMany({ where: { studentId: id } });
      await this.db.emergencyContact.createMany({
        data: contactRows(id, input.emergencyContacts),
      });
    }
    if (!status || status === current.status) return [];
    if (!isAssessmentEligible(status)) {
      // Withdrawn, graduated or sent back to onboarding: their cohort's assessments are no
      // longer theirs, from now, so nothing reminds them (see `releaseLeavers`).
      await this.assessmentSessions.releaseLeavers(current.userId);
    }
    return status === StudentStatus.ENROLLED ? this.enrolled(current) : [];
  }

  /**
   * What becoming enrolled means, by whichever route (decision 41): the account can sign in,
   * and the student is welcomed by email, once ever.
   */
  private async enrolled(student: { id: string; userId: string }): Promise<string[]> {
    // Enrolment is the point at which a waiting applicant must be able to sign in.
    await this.db.user.updateMany({
      where: { id: student.userId, status: UserStatus.PENDING },
      data: { status: UserStatus.ACTIVE },
    });
    const emailId = await this.mailer.queueEnrolled(student.id);
    return emailId ? [emailId] : [];
  }

  /**
   * Nobody is verified or enrolled past their documents (decision 45), whatever status they
   * come from. An admin who needs to move someone on uploads what is missing for them and
   * reviews it. A student added by hand, with no application, was never asked for any.
   */
  private async assertDocumentsApproved(student: {
    id: string;
    userId: string;
    trackId: string | null;
  }): Promise<void> {
    const { email } = await this.db.user.findUniqueOrThrow({
      where: { id: student.userId },
      select: { email: true },
    });
    const application = await this.db.application.findFirst({
      where: {
        OR: [
          { student: { id: student.id } },
          {
            applicantEmail: { equals: email, mode: 'insensitive' },
            status: ApplicationStatus.ADMISSION_ACCEPTED,
          },
        ],
      },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      select: { documents: true },
    });
    if (!application) return;
    const track = student.trackId
      ? await this.db.track.findUnique({ where: { id: student.trackId }, select: { name: true } })
      : null;
    const check = checkEnrolment(application.documents, track?.name);
    if (!check.ready) {
      throw DomainError.conflict(
        ErrorCode.DOCUMENTS_NOT_APPROVED,
        enrolmentBlockedMessage(check),
        'status',
      );
    }
  }

  /** Someone with an application is enrolled through it, not around it. */
  private async assertNotApplying(userId: string): Promise<void> {
    const { email } = await this.db.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true },
    });
    const open = await this.db.application.count({
      where: {
        applicantEmail: { equals: email, mode: 'insensitive' },
        status: { notIn: [ApplicationStatus.REJECTED, ApplicationStatus.ADMISSION_REJECTED] },
      },
    });
    if (open) {
      throw DomainError.conflict(
        ErrorCode.DOCUMENTS_NOT_APPROVED,
        'This person has an application. Admit them and review their documents there.',
        'userId',
      );
    }
  }

  private async assertNumberFree(studentNumber: string): Promise<void> {
    const taken = await this.db.student.count({ where: { studentNumber } });
    if (taken) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        'That student number is already in use.',
        'studentNumber',
      );
    }
  }

  private async assertPlacement(cohortId: string | null, trackId: string | null): Promise<void> {
    if (cohortId && !(await this.db.cohort.count({ where: { id: cohortId } }))) {
      throw DomainError.validation('cohortId', 'That cohort does not exist.');
    }
    if (trackId && !(await this.db.track.count({ where: { id: trackId } }))) {
      throw DomainError.validation('trackId', 'That track does not exist.');
    }
    if (cohortId && trackId) {
      const offered = await this.db.cohortTrack.count({ where: { cohortId, trackId } });
      if (!offered)
        throw DomainError.validation('trackId', 'That cohort does not offer this track.');
    }
  }

  // ── Importing past students ────────────────────────────────────────────────

  /**
   * Adds people who graduated before the portal existed. Each row stands alone: one that
   * cannot be added is reported and the rest go in.
   */
  async importAlumni(input: ImportStudentsDto) {
    const cohort = await this.db.cohort.findUnique({ where: { id: input.cohortId } });
    if (!cohort) throw DomainError.validation('cohortId', 'That cohort does not exist.');
    const tracks = await this.db.track.findMany({ select: { id: true, name: true } });
    const trackIds = new Map(tracks.map((track) => [track.name.trim().toLowerCase(), track.id]));

    let created = 0;
    let skipped = 0;
    const errors: { email: string; reason: string }[] = [];
    for (const row of input.students) {
      const trackId = trackIds.get(row.track.trim().toLowerCase());
      if (!trackId) {
        errors.push({ email: row.email, reason: `Track "${row.track}" not found` });
        continue;
      }
      try {
        if (await this.importOne(row, cohort, trackId)) created += 1;
        else skipped += 1;
      } catch {
        errors.push({ email: row.email, reason: 'This row could not be saved.' });
      }
    }
    return { created, skipped, errors };
  }

  /** False when the person already has a student record. */
  @Transactional()
  private async importOne(
    row: ImportedStudentDto,
    cohort: { id: string; startDate: Date; endDate: Date },
    trackId: string,
  ): Promise<boolean> {
    const existing = await this.db.user.findFirst({
      where: { email: { equals: row.email, mode: 'insensitive' } },
      select: { id: true, role: true, student: { select: { id: true } }, profile: true },
    });
    if (existing?.student) return false;
    const profile = {
      firstName: row.firstName,
      lastName: row.lastName,
      phone: row.phone ?? null,
      gender: row.gender ?? null,
      state: row.state ?? null,
    };
    let userId: string;
    if (existing) {
      userId = existing.id;
      if (!existing.profile) {
        await this.db.profile.create({ data: { userId, ...profile } });
      } else if (existing.role === Role.STUDENT) {
        await this.db.profile.update({
          where: { userId },
          data: { gender: row.gender, state: row.state },
        });
      }
    } else {
      const user = await this.db.user.create({
        data: {
          email: row.email,
          role: Role.STUDENT,
          status: UserStatus.ACTIVE,
          // No password: an imported graduate chooses one through "forgot password".
          passwordHash: NO_PASSWORD,
          profile: { create: profile },
        },
      });
      userId = user.id;
    }
    await this.db.student.create({
      data: {
        userId,
        studentNumber: `ALM-${randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`,
        enrollmentDate: cohort.startDate,
        graduationDate: row.graduationDate ?? cohort.endDate,
        status: StudentStatus.GRADUATED,
        cohortId: cohort.id,
        trackId,
      },
    });
    return true;
  }

  // ── Documents ──────────────────────────────────────────────────────────────

  async uploadDocument(
    idOrUserId: string,
    input: UploadStudentDocumentDto,
    user: AuthenticatedUser,
  ) {
    const { student, relation } = await this.access.open(idOrUserId, user, OWNER);
    const held = await this.db.studentDocument.count({ where: { studentId: student.id } });
    if (held >= MAX_DOCUMENTS) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        `A student can hold ${MAX_DOCUMENTS} documents at most. Remove one first.`,
      );
    }
    const file = decodeUpload(
      { contentType: input.contentType ?? '', base64Data: input.base64Data },
      DOCUMENT_TYPES,
      'Upload a PDF, an image or an Office file.',
    );
    const profile = await this.db.profile.findUnique({ where: { userId: student.userId } });
    const now = this.clock.now();
    const fileName = documentFileName(
      { firstName: profile?.firstName ?? '', lastName: profile?.lastName ?? '' },
      typeof input.metadata?.type === 'string' ? input.metadata.type : undefined,
      input.fileName,
      now,
    );
    const key = `students/${student.id}/${randomUUID()}-${fileName}`;
    await this.storage.put(key, file.buffer, file.contentType);
    try {
      await this.db.studentDocument.create({
        data: {
          studentId: student.id,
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
    return this.detail(student.id, relation);
  }

  async deleteDocument(idOrUserId: string, documentId: string, user: AuthenticatedUser) {
    const { student, relation } = await this.access.open(idOrUserId, user, OWNER);
    const document = await this.db.studentDocument.findFirst({
      where: { id: documentId, studentId: student.id },
    });
    if (!document) throw DomainError.notFound('Document not found');
    await this.db.studentDocument.delete({ where: { id: documentId } });
    await this.storage.delete(document.fileKey);
    return this.detail(student.id, relation);
  }

  /**
   * The onboarding documents a student sent with their application, and where each stands on
   * the two separate questions asked of it:
   *
   * - `review`: what an admin decided (`pending`, `approved`, `rejected`). This is the status
   *   of the document.
   * - `automaticCheck`: what the automatic reading made of the file (`pending`, `completed`,
   *   `failed`, `skipped`), which is advice for the reviewer and may never have run.
   *
   * `reviewSummary` and `automaticCheckSummary` count them. The flat `ocrStatus`,
   * `reviewStatus` and `summary` fields are the same facts under their older names, kept so a
   * portal built before the split keeps working.
   */
  async documentVerification(idOrUserId: string, user: AuthenticatedUser) {
    const { student } = await this.access.open(idOrUserId, user, ADMIN);
    const application = await this.applicationOf(student);
    const docs = application?.documents ?? [];
    const withStatus = (status: string) => docs.filter((doc) => doc.ocrStatus === status);
    const reviewed = (status: string) => docs.filter((doc) => doc.reviewStatus === status).length;
    const mismatch = (doc: (typeof docs)[number]) =>
      (doc.ocrMetadata as { typeMismatch?: unknown } | null)?.typeMismatch === true;
    const completed = withStatus('completed');
    const automaticCheckSummary = {
      total: docs.length,
      completed: completed.length,
      failed: withStatus('failed').length,
      pending: withStatus('pending').length,
      skipped: withStatus('skipped').length,
      allSigned: application
        ? completed.length > 0 && completed.every((doc) => doc.signatureDetected === true)
        : true,
      hasTypeMismatch: docs.some(mismatch),
    };
    const track = student.trackId
      ? await this.db.track.findUnique({ where: { id: student.trackId }, select: { name: true } })
      : null;
    return {
      applicationId: application?.id ?? null,
      /** What still stands between this student and enrolment. Null with no application. */
      enrolment: application ? checkEnrolment(docs, track?.name) : null,
      documents: await Promise.all(
        docs.map(async (doc) => ({
          id: doc.id,
          fileKey: doc.fileKey,
          fileName: doc.fileName,
          fileType: doc.fileType,
          documentType: expectedTypeOf(doc),
          url: await this.storage.signedUrl(doc.fileKey, DOCUMENT_URL_TTL_SECONDS),
          uploadedAt: doc.uploadedAt.toISOString(),
          // Null for a file an admin attached to the application: it is not reviewed.
          review: doc.reviewStatus
            ? {
                status: doc.reviewStatus as ReviewStatus,
                reviewedAt: doc.reviewedAt?.toISOString() ?? null,
                rejectionReason: doc.rejectionReason,
              }
            : null,
          // Null when the file was never put forward for the automatic check.
          automaticCheck: doc.ocrStatus
            ? {
                status: doc.ocrStatus,
                error: doc.ocrError,
                detectedType: doc.classifiedType,
                confidence: doc.classificationConf,
                signatureDetected: doc.signatureDetected,
                signatureConfidence: doc.signatureConf,
                typeMismatch: mismatch(doc),
                processedAt: doc.ocrProcessedAt?.toISOString() ?? null,
              }
            : null,
          // The same facts under their older, flat names.
          ocrStatus: doc.ocrStatus,
          ocrError: doc.ocrError,
          classifiedType: doc.classifiedType,
          classificationConf: doc.classificationConf,
          signatureDetected: doc.signatureDetected,
          signatureConf: doc.signatureConf,
          typeMismatch: mismatch(doc),
          ocrProcessedAt: doc.ocrProcessedAt?.toISOString() ?? null,
          reviewStatus: doc.reviewStatus,
          reviewedAt: doc.reviewedAt?.toISOString() ?? null,
          rejectionReason: doc.rejectionReason,
        })),
      ),
      reviewSummary: {
        total: docs.filter((doc) => doc.reviewStatus !== null).length,
        pendingReview: reviewed('pending'),
        approved: reviewed('approved'),
        rejected: reviewed('rejected'),
      },
      automaticCheckSummary,
      /** The automatic check's counts under their older name. Not the review. */
      summary: automaticCheckSummary,
    };
  }

  /** Puts the student's PDFs back in line for the document check. */
  async recheckDocuments(idOrUserId: string, user: AuthenticatedUser) {
    const { student } = await this.access.open(idOrUserId, user, ADMIN);
    const application = await this.applicationOf(student);
    if (!application) throw DomainError.notFound('No application found for this student');
    const pdfs = application.documents.filter(
      (doc) => doc.fileType === 'application/pdf' || doc.fileName.toLowerCase().endsWith('.pdf'),
    );
    if (!pdfs.length) return { queued: 0, message: 'No PDF documents to process' };
    await this.db.applicationDocument.updateMany({
      where: { id: { in: pdfs.map((doc) => doc.id) } },
      data: { ocrStatus: 'pending', ocrError: null },
    });
    return { queued: pdfs.length, message: `Queued ${pdfs.length} document(s) for verification` };
  }

  /**
   * The application a student came from, with its documents: the one their record names, or,
   * for a record made before that link existed, the latest one under their email address.
   */
  private async applicationOf(student: { id: string; userId: string }) {
    const select = {
      id: true,
      documents: { orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }] },
    } satisfies Prisma.ApplicationSelect;
    const linked = await this.db.application.findFirst({
      where: { student: { id: student.id } },
      select,
    });
    if (linked) return linked;
    const user = await this.db.user.findUniqueOrThrow({
      where: { id: student.userId },
      select: { email: true },
    });
    return this.db.application.findFirst({
      where: { applicantEmail: { equals: user.email, mode: 'insensitive' } },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      select,
    });
  }

  // ── ID card ────────────────────────────────────────────────────────────────

  /** The student's ID card as a page of HTML, with the photo sent or the one on their profile. */
  async idCard(idOrUserId: string, imageBase64: string | undefined, user: AuthenticatedUser) {
    const { student } = await this.access.open(idOrUserId, user, OWNER);
    const row = await this.db.student.findUniqueOrThrow({
      where: { id: student.id },
      include: {
        user: { include: { profile: true } },
        track: { select: { name: true } },
        cohort: { select: { name: true } },
      },
    });
    const profile = row.user.profile;
    const image = imageBase64
      ? photoDataUrl(imageBase64)
      : profile?.avatarKey
        ? await this.storage.signedUrl(profile.avatarKey, DOCUMENT_URL_TTL_SECONDS)
        : '';
    const values: Record<string, string> = {
      FirstName: profile?.firstName ?? '',
      LastName: profile?.lastName ?? '',
      StudentNumber: row.studentNumber,
      TrackName: row.track?.name ?? '',
      CohortName: row.cohort?.name ?? '',
      Image: image,
    };
    this.idCardTemplate ??= readFileSync(
      join(__dirname, '..', 'email', 'templates', 'id-card.html'),
      'utf8',
    );
    const html = this.idCardTemplate.replace(/\{\{\s*\.(\w+)\s*\}\}/g, (_, key: string) =>
      escapeHtml(values[key] ?? ''),
    );
    return { html, studentNumber: row.studentNumber };
  }
}

/** What the applicant was asked to upload ("passport"), when the upload said. */
function expectedTypeOf(doc: { ocrMetadata: unknown }): string | null {
  const expected = (doc.ocrMetadata as { expectedType?: unknown } | null)?.expectedType;
  return typeof expected === 'string' && expected ? expected : null;
}

/** A photo sent as base64, checked to be a real image, as a `data:` address for the card. */
function photoDataUrl(imageBase64: string): string {
  const base64 = imageBase64.replace(/^data:[^;,]*;base64,/, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
    throw DomainError.validation('imageBase64', 'The photo could not be read. Try another one.');
  }
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length > MAX_FILE_BYTES) {
    throw DomainError.validation('imageBase64', `The photo is larger than ${MAX_FILE_LABEL}.`);
  }
  // Every image type here has a known signature, so a match means it really is one.
  const type = Object.keys(IMAGE_TYPES).find((candidate) => contentMatchesType(buffer, candidate));
  if (!buffer.length || !type) {
    throw DomainError.validation('imageBase64', 'Upload a PNG, JPEG, GIF or WebP photo.');
  }
  return `data:${type};base64,${base64}`;
}
