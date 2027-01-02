import { Inject, Injectable } from '@nestjs/common';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { pagination } from '../../common/dto/pagination.dto';
import { DomainError } from '../../common/errors/domain.error';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { AttendanceStatus } from '../../generated/prisma/enums';
import { MeetingAttendance } from '../meetings/meeting-attendance.service';
import type { ProgressRecordDto } from './students.responses';
import { StudentAccess, type StudentRelation } from './student-access.service';
import type {
  CreateProgressDto,
  ListAttendanceQueryDto,
  ListProgressQueryDto,
  UpdateProgressDto,
} from './students.dto';

const withCourse = {
  enrollment: {
    select: { id: true, course: { select: { id: true, code: true, title: true } } },
  },
} as const;

type ProgressRow = Prisma.ProgressSnapshotGetPayload<{ include: typeof withCourse }>;

/** The two verdicts a meeting records, as the register's statuses. */
const MEETING_VERDICT: Partial<Record<AttendanceStatus, boolean>> = {
  [AttendanceStatus.PRESENT]: true,
  [AttendanceStatus.ABSENT]: false,
};

const READERS: StudentRelation[] = ['admin', 'teacher', 'self'];
const RECORDERS: StudentRelation[] = ['admin', 'teacher'];

const presentProgress = (row: ProgressRow): ProgressRecordDto => ({
  id: row.id,
  enrollment: row.enrollment,
  milestone: row.milestone,
  status: row.status,
  score: row.score,
  metadata: row.metadata as Record<string, unknown> | null,
  recordedAt: row.recordedAt.toISOString(),
});

/** A student's attendance and progress. Their teachers and admins record; the student reads. */
@Injectable()
export class StudentRecordsService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly access: StudentAccess,
    private readonly meetings: MeetingAttendance,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  // ── Attendance ─────────────────────────────────────────────────────────────

  /**
   * A student's register, as the meetings recorded it: every ended meeting they were invited
   * to and have been marked for, newest first. A meeting marks someone present or absent and
   * nothing else, so asking for `LATE` or `EXCUSED` finds nothing.
   */
  async listAttendance(idOrUserId: string, query: ListAttendanceQueryDto, user: AuthenticatedUser) {
    const { student } = await this.access.open(idOrUserId, user, READERS);
    if (query.status && !(query.status in MEETING_VERDICT)) {
      return { attendance: [], pagination: pagination(query, 0) };
    }
    const { sessions, total } = await this.meetings.sessions(student.userId, {
      attended: query.status ? MEETING_VERDICT[query.status] : undefined,
      skip: query.skip,
      take: query.limit,
    });
    return {
      attendance: sessions.map((session) => ({
        id: session.meetingId,
        meetingId: session.meetingId,
        title: session.title,
        sessionDate: session.startTime.toISOString(),
        endTime: session.endTime.toISOString(),
        timezone: session.timezone,
        status: session.attended ? AttendanceStatus.PRESENT : AttendanceStatus.ABSENT,
        joinTime: session.joinTime?.toISOString() ?? null,
        leaveTime: session.leaveTime?.toISOString() ?? null,
      })),
      pagination: pagination(query, total),
    };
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
