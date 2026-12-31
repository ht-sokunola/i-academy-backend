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
import { Role, StudentStatus, UserStatus } from '../../generated/prisma/enums';
import { documentFileName } from '../applications/document-names';
import { MeetingAttendance } from '../meetings/meeting-attendance.service';
import { AtRiskService } from './at-risk.service';
import { StudentAccess, type StudentRelation, taughtBy } from './student-access.service';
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
  private async detail(id: string, relation: StudentRelation) {
    const row = await this.db.student.findUniqueOrThrow({ where: { id }, include: detailInclude });
    return {
      ...(await this.summary.present(row)),
      graduationDate: row.graduationDate?.toISOString() ?? null,
      extras: row.extras ?? null,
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
    const id = await this.insert(input);
    return this.detail(id, 'admin');
  }

  @Transactional()
  private async insert(input: CreateStudentDto): Promise<string> {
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
    const student = await this.db.student.create({
      data: {
        userId: input.userId,
        studentNumber: input.studentNumber,
        enrollmentDate: input.enrollmentDate,
        status: input.status ?? StudentStatus.ENROLLED,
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
    return student.id;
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
    await this.change(student.id, input);
    return this.detail(student.id, relation);
  }

  @Transactional()
  private async change(id: string, input: UpdateStudentDto): Promise<void> {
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
    if (input.status === StudentStatus.ENROLLED) {
      // Enrolment is the point at which a waiting applicant must be able to sign in.
      await this.db.user.updateMany({
        where: { id: current.userId, status: UserStatus.PENDING },
        data: { status: UserStatus.ACTIVE },
      });
    }
    if (input.emergencyContacts) {
      await this.db.emergencyContact.deleteMany({ where: { studentId: id } });
      await this.db.emergencyContact.createMany({
        data: contactRows(id, input.emergencyContacts),
      });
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
          passwordHash: '!no-password',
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

  /** The onboarding documents a student sent with their application, and how each check went. */
  async documentVerification(idOrUserId: string, user: AuthenticatedUser) {
    const { student } = await this.access.open(idOrUserId, user, ADMIN);
    const application = await this.latestApplication(student.userId);
    const docs = application?.documents ?? [];
    const withStatus = (status: string) => docs.filter((doc) => doc.ocrStatus === status);
    const reviewed = (status: string) => docs.filter((doc) => doc.reviewStatus === status).length;
    const mismatch = (doc: (typeof docs)[number]) =>
      (doc.ocrMetadata as { typeMismatch?: unknown } | null)?.typeMismatch === true;
    const completed = withStatus('completed');
    return {
      applicationId: application?.id ?? null,
      documents: await Promise.all(
        docs.map(async (doc) => ({
          id: doc.id,
          fileKey: doc.fileKey,
          fileName: doc.fileName,
          fileType: doc.fileType,
          url: await this.storage.signedUrl(doc.fileKey, DOCUMENT_URL_TTL_SECONDS),
          ocrStatus: doc.ocrStatus,
          ocrError: doc.ocrError,
          classifiedType: doc.classifiedType,
          classificationConf: doc.classificationConf,
          signatureDetected: doc.signatureDetected,
          signatureConf: doc.signatureConf,
          typeMismatch: mismatch(doc),
          ocrProcessedAt: doc.ocrProcessedAt?.toISOString() ?? null,
          uploadedAt: doc.uploadedAt.toISOString(),
          reviewStatus: doc.reviewStatus,
          reviewedAt: doc.reviewedAt?.toISOString() ?? null,
          rejectionReason: doc.rejectionReason,
        })),
      ),
      summary: {
        total: docs.length,
        completed: completed.length,
        failed: withStatus('failed').length,
        pending: withStatus('pending').length,
        skipped: withStatus('skipped').length,
        allSigned: application
          ? completed.length > 0 && completed.every((doc) => doc.signatureDetected === true)
          : true,
        hasTypeMismatch: docs.some(mismatch),
      },
      reviewSummary: {
        pendingReview: reviewed('pending'),
        approved: reviewed('approved'),
        rejected: reviewed('rejected'),
      },
    };
  }

  /** Puts the student's PDFs back in line for the document check. */
  async recheckDocuments(idOrUserId: string, user: AuthenticatedUser) {
    const { student } = await this.access.open(idOrUserId, user, ADMIN);
    const application = await this.latestApplication(student.userId);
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

  private async latestApplication(userId: string) {
    const user = await this.db.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true },
    });
    return this.db.application.findFirst({
      where: { applicantEmail: { equals: user.email, mode: 'insensitive' } },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, documents: { orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }] } },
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
