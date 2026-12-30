import { Inject, Injectable } from '@nestjs/common';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { pagination } from '../../common/dto/pagination.dto';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { StudentAccess, type StudentRelation } from './student-access.service';
import type {
  CreateAttendanceDto,
  CreateProgressDto,
  ListAttendanceQueryDto,
  ListProgressQueryDto,
  UpdateAttendanceDto,
  UpdateProgressDto,
} from './students.dto';

const withCourse = {
  enrollment: {
    select: { id: true, course: { select: { id: true, code: true, title: true } } },
  },
} as const;

type AttendanceRow = Prisma.AttendanceRecordGetPayload<{ include: typeof withCourse }>;
type ProgressRow = Prisma.ProgressSnapshotGetPayload<{ include: typeof withCourse }>;

const READERS: StudentRelation[] = ['admin', 'teacher', 'self'];
const RECORDERS: StudentRelation[] = ['admin', 'teacher'];

const presentAttendance = (row: AttendanceRow) => ({
  id: row.id,
  enrollment: row.enrollment,
  sessionDate: row.sessionDate.toISOString(),
  status: row.status,
  notes: row.notes,
  recordedAt: row.recordedAt.toISOString(),
});

const presentProgress = (row: ProgressRow) => ({
  id: row.id,
  enrollment: row.enrollment,
  milestone: row.milestone,
  status: row.status,
  score: row.score,
  metadata: row.metadata ?? null,
  recordedAt: row.recordedAt.toISOString(),
});

/** A student's attendance and progress. Their teachers and admins record; the student reads. */
@Injectable()
export class StudentRecordsService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly access: StudentAccess,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  // ── Attendance ─────────────────────────────────────────────────────────────

  async listAttendance(idOrUserId: string, query: ListAttendanceQueryDto, user: AuthenticatedUser) {
    const { student } = await this.access.open(idOrUserId, user, READERS);
    const where: Prisma.AttendanceRecordWhereInput = {
      enrollment: { studentId: student.id },
      ...(query.enrollmentId ? { enrollmentId: query.enrollmentId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.attendanceRecord.findMany({
        where,
        include: withCourse,
        orderBy: [{ sessionDate: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.limit,
      }),
      this.db.attendanceRecord.count({ where }),
    ]);
    return { attendance: rows.map(presentAttendance), pagination: pagination(query, total) };
  }

  async createAttendance(idOrUserId: string, input: CreateAttendanceDto, user: AuthenticatedUser) {
    const { student } = await this.access.open(idOrUserId, user, RECORDERS);
    await this.assertEnrollment(student.id, input.enrollmentId);
    const taken = await this.db.attendanceRecord.count({
      where: { enrollmentId: input.enrollmentId, sessionDate: input.sessionDate },
    });
    if (taken) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        'Attendance for that session is already recorded. Change it instead.',
        'sessionDate',
      );
    }
    const row = await this.db.attendanceRecord.create({
      data: {
        enrollmentId: input.enrollmentId,
        sessionDate: input.sessionDate,
        status: input.status,
        notes: input.notes,
        recordedAt: this.clock.now(),
      },
      include: withCourse,
    });
    return presentAttendance(row);
  }

  async updateAttendance(
    idOrUserId: string,
    attendanceId: string,
    input: UpdateAttendanceDto,
    user: AuthenticatedUser,
  ) {
    const { student } = await this.access.open(idOrUserId, user, RECORDERS);
    const found = await this.db.attendanceRecord.count({
      where: { id: attendanceId, enrollment: { studentId: student.id } },
    });
    if (!found) throw DomainError.notFound('Attendance record not found');
    const row = await this.db.attendanceRecord.update({
      where: { id: attendanceId },
      data: { status: input.status, notes: input.notes },
      include: withCourse,
    });
    return presentAttendance(row);
  }

  // ── Progress ───────────────────────────────────────────────────────────────

  async listProgress(idOrUserId: string, query: ListProgressQueryDto, user: AuthenticatedUser) {
    const { student } = await this.access.open(idOrUserId, user, READERS);
    const where: Prisma.ProgressSnapshotWhereInput = {
      enrollment: { studentId: student.id },
      ...(query.enrollmentId ? { enrollmentId: query.enrollmentId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.progressSnapshot.findMany({
        where,
        include: withCourse,
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.limit,
      }),
      this.db.progressSnapshot.count({ where }),
    ]);
    return { progress: rows.map(presentProgress), pagination: pagination(query, total) };
  }

  async createProgress(idOrUserId: string, input: CreateProgressDto, user: AuthenticatedUser) {
    const { student } = await this.access.open(idOrUserId, user, RECORDERS);
    await this.assertEnrollment(student.id, input.enrollmentId);
    const row = await this.db.progressSnapshot.create({
      data: {
        enrollmentId: input.enrollmentId,
        milestone: input.milestone,
        status: input.status,
        score: input.score,
        metadata: input.metadata as Prisma.InputJsonValue | undefined,
        recordedAt: this.clock.now(),
      },
      include: withCourse,
    });
    return presentProgress(row);
  }

  async updateProgress(
    idOrUserId: string,
    progressId: string,
    input: UpdateProgressDto,
    user: AuthenticatedUser,
  ) {
    const { student } = await this.access.open(idOrUserId, user, RECORDERS);
    const found = await this.db.progressSnapshot.count({
      where: { id: progressId, enrollment: { studentId: student.id } },
    });
    if (!found) throw DomainError.notFound('Progress record not found');
    const row = await this.db.progressSnapshot.update({
      where: { id: progressId },
      data: {
        status: input.status,
        score: input.score,
        metadata: input.metadata as Prisma.InputJsonValue | undefined,
      },
      include: withCourse,
    });
    return presentProgress(row);
  }

  private async assertEnrollment(studentId: string, enrollmentId: string): Promise<void> {
    const found = await this.db.enrollment.count({ where: { id: enrollmentId, studentId } });
    if (!found) {
      throw DomainError.validation('enrollmentId', 'That enrolment is not this student’s.');
    }
  }
}
