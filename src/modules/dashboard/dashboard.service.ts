import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import type { EmailConfig } from '../../config';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import {
  ApplicationStatus,
  CohortStatus,
  EmailOutboxStatus,
  EnrollmentStatus,
  ProgressStatus,
  StudentStatus,
} from '../../generated/prisma/enums';
import { MeetingAttendance } from '../meetings/meeting-attendance.service';
import { AtRiskService } from '../students/at-risk.service';
import { lastHours, lastMonths, localWeek } from './academy-time';

const APPLICATION_COLOURS: Record<string, string> = {
  PENDING: '#f59e0b',
  REVIEWING: '#8b5cf6',
  APPROVED: '#10b981',
  REJECTED: '#ef4444',
  ASSESSMENT_SCHEDULED: '#3b82f6',
  ASSESSMENT_SUBMITTED: '#06b6d4',
  AWAITING_ADMISSION: '#f59e0b',
  ADMISSION_OFFERED: '#14b8a6',
  ADMISSION_ACCEPTED: '#22c55e',
  ADMISSION_REJECTED: '#f43f5e',
};
const ENROLLMENT_COLOURS: Record<string, string> = {
  ACTIVE: '#3b82f6',
  COMPLETED: '#10b981',
  WITHDRAWN: '#ef4444',
  SUSPENDED: '#f59e0b',
};
const OTHER_COLOUR = '#9ca3af';
const DAY_MS = 86_400_000;

const cohortWithCount = { _count: { select: { students: true } } } satisfies Prisma.CohortInclude;
type CohortRow = Prisma.CohortGetPayload<{ include: typeof cohortWithCount }>;
type Dates = { startDate: Date; endDate: Date };

const activityInclude = {
  enrollment: {
    select: { student: { select: { user: { select: { email: true, profile: true } } } } },
  },
} as const;

/** A share as a percentage to one decimal place; 0 when there is nothing to share. */
const percent = (part: number, whole: number) =>
  whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0;

const nameOf = (user: { email: string; profile: { firstName: string; lastName: string } | null }) =>
  `${user.profile?.firstName ?? ''} ${user.profile?.lastName ?? ''}`.trim() || user.email;

/** One figure per status, in the enum's order, leaving out statuses nobody is at. */
function distribution<S extends string>(
  statuses: readonly S[],
  rows: { status: S; _count: { _all: number } }[],
  colours: Record<string, string>,
) {
  const counts = new Map(rows.map((row) => [row.status, row._count._all]));
  return statuses
    .map((status) => ({
      status,
      count: counts.get(status) ?? 0,
      color: colours[status] ?? OTHER_COLOUR,
    }))
    .filter((item) => item.count > 0);
}

@Injectable()
export class DashboardService extends PrismaRepository {
  private readonly timeZone: string;

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly attendance: MeetingAttendance,
    private readonly risk: AtRiskService,
    config: ConfigService,
  ) {
    super(txHost);
    // The academy keeps one clock: the zone its emails already state times in.
    this.timeZone = config.getOrThrow<EmailConfig>('email').timezone;
  }

  // ── Admin ──────────────────────────────────────────────────────────────────

  /**
   * Before the current cohort starts this is about its applications; once it has started,
   * about its students. With no cohort at all, everything is zero.
   */
  async admin() {
    const cohort = await this.currentCohort();
    if (!cohort) {
      return {
        phase: 'applications' as const,
        currentCohort: null,
        metrics: { totalApplications: 0, pendingReviews: 0, assessmentsScheduled: 0 },
        applicationStatusDistribution: [],
        applicationsTrend: [],
        recentApplications: [],
      };
    }
    return this.clock.now() >= cohort.startDate
      ? this.cohortPhase(cohort)
      : this.applicationsPhase(cohort);
  }

  /** The active cohort, else the next one, else a draft, else the one that finished last. */
  private async currentCohort(): Promise<CohortRow | null> {
    for (const status of [CohortStatus.ACTIVE, CohortStatus.UPCOMING, CohortStatus.DRAFT]) {
      const cohort = await this.db.cohort.findFirst({
        where: { status },
        include: cohortWithCount,
        orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
      });
      if (cohort) return cohort;
    }
    return this.db.cohort.findFirst({
      where: { status: CohortStatus.COMPLETED },
      include: cohortWithCount,
      orderBy: [{ endDate: 'desc' }, { id: 'desc' }],
    });
  }

  /** How far through its dates a cohort is, 0 to 100. */
  private elapsed({ startDate, endDate }: Dates): number {
    const length = endDate.getTime() - startDate.getTime();
    if (length <= 0) return 0;
    const done = this.clock.now().getTime() - startDate.getTime();
    return Math.min(100, Math.max(0, Math.round((done / length) * 100)));
  }

  private cohortSummary(cohort: CohortRow) {
    return {
      id: cohort.id,
      name: cohort.name,
      status: cohort.status,
      startDate: cohort.startDate.toISOString(),
      endDate: cohort.endDate.toISOString(),
      studentCount: cohort._count.students,
      maxStudents: cohort.maxStudents,
      progress: this.elapsed(cohort),
    };
  }

  private async applicationsPhase(cohort: CohortRow) {
    const where = { cohortId: cohort.id };
    const [byStatus, trend, recent] = await Promise.all([
      this.db.application.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.applicationsTrend(cohort.id),
      this.db.application.findMany({
        where,
        orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
        take: 5,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          applicantEmail: true,
          status: true,
          submittedAt: true,
        },
      }),
    ]);
    const count = (...statuses: ApplicationStatus[]) =>
      byStatus
        .filter((row) => statuses.includes(row.status))
        .reduce((sum, row) => sum + row._count._all, 0);
    return {
      phase: 'applications' as const,
      currentCohort: this.cohortSummary(cohort),
      metrics: {
        totalApplications: byStatus.reduce((sum, row) => sum + row._count._all, 0),
        pendingReviews: count(ApplicationStatus.PENDING, ApplicationStatus.REVIEWING),
        assessmentsScheduled: count(ApplicationStatus.ASSESSMENT_SCHEDULED),
      },
      applicationStatusDistribution: distribution(
        Object.values(ApplicationStatus),
        byStatus,
        APPLICATION_COLOURS,
      ),
      applicationsTrend: trend,
      recentApplications: recent.map((application) => ({
        id: application.id,
        name:
          [application.firstName, application.lastName].filter(Boolean).join(' ') ||
          application.applicantEmail,
        cohortName: cohort.name,
        status: application.status,
        createdAt: application.submittedAt.toISOString(),
      })),
    };
  }

  /** Applications per month for the last twelve months, by the academy's calendar. */
  private async applicationsTrend(cohortId: string) {
    const months = lastMonths(this.clock.now(), this.timeZone, 12);
    const since = new Date(this.clock.now().getTime() - 367 * DAY_MS);
    const rows = await this.db.$queryRaw<{ month: string; count: number }[]>`
      SELECT to_char(("submitted_at" AT TIME ZONE 'UTC') AT TIME ZONE ${this.timeZone}, 'YYYY-MM') AS month,
             COUNT(*)::int AS count
      FROM "applications"
      WHERE "cohort_id" = ${cohortId}::uuid AND "submitted_at" >= ${since}
      GROUP BY 1`;
    const counts = new Map(rows.map((row) => [row.month, row.count]));
    return months.map(({ key, label }) => ({ month: label, count: counts.get(key) ?? 0 }));
  }

  private async cohortPhase(cohort: CohortRow) {
    const students: Prisma.StudentWhereInput = { cohortId: cohort.id };
    const records = { enrollment: { student: students } };
    const [active, atRisk, attendance, enrollments, progress, topPerformers, recentActivity] =
      await Promise.all([
        this.db.student.count({ where: { ...students, status: StudentStatus.ENROLLED } }),
        this.risk.count(students),
        // Attendance is what the meetings recorded for this cohort's students.
        this.userIds(students).then((ids) => this.attendance.totals(ids)),
        this.db.enrollment.groupBy({
          by: ['status'],
          where: { student: students },
          _count: { _all: true },
        }),
        this.db.progressSnapshot.groupBy({
          by: ['status'],
          where: records,
          _count: { _all: true },
        }),
        this.topPerformers(cohort.id),
        this.recentActivity(students),
      ]);
    const total = (rows: { _count: { _all: number } }[]) =>
      rows.reduce((sum, row) => sum + row._count._all, 0);
    const of = <S>(rows: { status: S; _count: { _all: number } }[], ...statuses: S[]) =>
      total(rows.filter((row) => statuses.includes(row.status)));
    return {
      phase: 'cohort' as const,
      currentCohort: this.cohortSummary(cohort),
      metrics: {
        totalStudents: cohort._count.students,
        activeStudents: active,
        /** Enrolled students below the attendance minimum or failing their assessments. */
        atRiskStudents: atRisk,
        attendanceRate: percent(attendance.attended, attendance.marked),
        /** Marked places behind the rate: 0 means nothing has been marked, not 0%. */
        attendanceRecords: attendance.marked,
        completionRate: percent(of(enrollments, EnrollmentStatus.COMPLETED), total(enrollments)),
        overallProgress: percent(of(progress, ProgressStatus.COMPLETED), total(progress)),
      },
      // A meeting marks someone present or absent, nothing else.
      attendanceSummary: {
        present: attendance.attended,
        absent: attendance.marked - attendance.attended,
      },
      topPerformers,
      enrollmentStatusDistribution: distribution(
        Object.values(EnrollmentStatus),
        enrollments,
        ENROLLMENT_COLOURS,
      ),
      recentActivity,
    };
  }

  /** The five students with the best average score, worked out by the database. */
  private async topPerformers(cohortId: string) {
    const rows = await this.db.$queryRaw<
      { id: string; avg_score: number | null; completed: number; total: number }[]
    >`
      SELECT s."id",
             AVG(p."score")::float AS avg_score,
             COUNT(p."id") FILTER (WHERE p."status" = 'COMPLETED')::int AS completed,
             COUNT(p."id")::int AS total
      FROM "students" s
      LEFT JOIN "enrollments" e ON e."student_id" = s."id"
      LEFT JOIN "progress_snapshots" p ON p."enrollment_id" = e."id"
      WHERE s."cohort_id" = ${cohortId}::uuid
      GROUP BY s."id"
      ORDER BY AVG(p."score") DESC NULLS LAST, completed DESC, s."id" ASC
      LIMIT 5`;
    const students = await this.db.student.findMany({
      where: { id: { in: rows.map((row) => row.id) } },
      select: { id: true, user: { select: { email: true, profile: true } } },
    });
    const users = new Map(students.map((student) => [student.id, student.user]));
    return rows.flatMap((row) => {
      const user = users.get(row.id);
      if (!user) return [];
      return {
        id: row.id,
        name: nameOf(user),
        email: user.email,
        avgScore: Math.round((row.avg_score ?? 0) * 10) / 10,
        completedMilestones: row.completed,
        totalMilestones: row.total,
      };
    });
  }

  /** The user ids of these students, which is how meeting attendance knows them. */
  private async userIds(students: Prisma.StudentWhereInput): Promise<string[]> {
    const rows = await this.db.student.findMany({ where: students, select: { userId: true } });
    return rows.map((row) => row.userId);
  }

  /**
   * The ten latest attendance marks and milestones among these students. A mark is dated by
   * the end of its meeting, which is the earliest it can mean anything.
   */
  private async recentActivity(students: Prisma.StudentWhereInput) {
    const people = await this.db.student.findMany({
      where: students,
      select: { userId: true, user: { select: { email: true, profile: true } } },
    });
    const userOf = new Map(people.map((person) => [person.userId, person.user]));
    const [marks, progress] = await Promise.all([
      this.attendance.latest([...userOf.keys()], 10),
      this.db.progressSnapshot.findMany({
        where: { enrollment: { student: students } },
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
        take: 10,
        include: activityInclude,
      }),
    ]);
    return [
      ...marks.flatMap((mark) => {
        const user = userOf.get(mark.userId);
        if (!user) return [];
        return {
          id: `${mark.meetingId}:${mark.userId}`,
          studentName: nameOf(user),
          type: 'attendance' as const,
          detail: `Marked ${mark.attended ? 'present' : 'absent'} at ${mark.title}`,
          recordedAt: mark.endTime.toISOString(),
        };
      }),
      ...progress.map((snapshot) => ({
        id: snapshot.id,
        studentName: nameOf(snapshot.enrollment.student.user),
        type: 'progress' as const,
        detail: `${snapshot.status === ProgressStatus.COMPLETED ? 'Completed' : 'Updated'} milestone: ${snapshot.milestone}`,
        recordedAt: snapshot.recordedAt.toISOString(),
      })),
    ]
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))
      .slice(0, 10);
  }

  // ── Student ────────────────────────────────────────────────────────────────

  async student(user: AuthenticatedUser) {
    const student = await this.db.student.findUnique({
      where: { userId: user.id },
      include: { cohort: true, track: { select: { name: true } } },
    });
    if (!student) {
      return {
        metrics: {
          attendanceRate: 0,
          attendanceRecords: 0,
          coursesEnrolled: 0,
          assignmentsPending: 0,
          overallProgress: 0,
        },
        cohort: null,
        upcomingSessions: [],
        recentProgress: [],
      };
    }
    const mine = { enrollment: { studentId: student.id } };
    const withCourse = { enrollment: { select: { course: { select: { title: true } } } } } as const;
    const [attendance, coursesEnrolled, progress, upcoming, recent] = await Promise.all([
      // Their own places at meetings that have ended and been marked.
      this.attendance.totals([user.id]),
      this.db.enrollment.count({
        where: { studentId: student.id, status: EnrollmentStatus.ACTIVE },
      }),
      this.db.progressSnapshot.groupBy({ by: ['status'], where: mine, _count: { _all: true } }),
      this.attendance.upcomingFor(user.id, 5),
      this.db.progressSnapshot.findMany({
        where: mine,
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
        take: 5,
        include: withCourse,
      }),
    ]);
    const total = (rows: { _count: { _all: number } }[]) =>
      rows.reduce((sum, row) => sum + row._count._all, 0);
    const of = <S>(rows: { status: S; _count: { _all: number } }[], ...statuses: S[]) =>
      total(rows.filter((row) => statuses.includes(row.status)));
    const { cohort } = student;
    return {
      metrics: {
        attendanceRate: percent(attendance.attended, attendance.marked),
        /** Marked sessions behind the rate: 0 means nothing has been marked, not 0%. */
        attendanceRecords: attendance.marked,
        coursesEnrolled,
        assignmentsPending: of(progress, ProgressStatus.NOT_STARTED, ProgressStatus.IN_PROGRESS),
        overallProgress: percent(of(progress, ProgressStatus.COMPLETED), total(progress)),
      },
      cohort: cohort
        ? {
            id: cohort.id,
            name: cohort.name,
            status: cohort.status,
            startDate: cohort.startDate.toISOString(),
            endDate: cohort.endDate.toISOString(),
            progress: this.elapsed(cohort),
            trackName: student.track?.name ?? null,
          }
        : null,
      // The next meetings they are invited to.
      upcomingSessions: upcoming.map((meeting) => ({
        id: meeting.id,
        title: meeting.title,
        sessionDate: meeting.startTime.toISOString(),
        endTime: meeting.endTime.toISOString(),
        timezone: meeting.timezone,
      })),
      recentProgress: recent.map((snapshot) => ({
        id: snapshot.id,
        milestone: snapshot.milestone,
        courseName: snapshot.enrollment.course.title,
        status: snapshot.status,
        score: snapshot.score,
        recordedAt: snapshot.recordedAt.toISOString(),
      })),
    };
  }

  // ── Trainer ────────────────────────────────────────────────────────────────

  /** The cohorts running the tracks this person teaches, and the students on those tracks. */
  async trainer(user: AuthenticatedUser) {
    const offered = await this.db.cohortTrack.findMany({
      where: { track: { tutors: { some: { tutor: { userId: user.id } } } } },
      select: {
        trackId: true,
        track: { select: { name: true } },
        cohort: {
          select: {
            id: true,
            name: true,
            status: true,
            startDate: true,
            endDate: true,
            maxStudents: true,
          },
        },
      },
      orderBy: [{ cohort: { startDate: 'desc' } }, { cohortId: 'asc' }, { trackId: 'asc' }],
    });
    if (!offered.length) {
      return {
        metrics: {
          totalStudents: 0,
          cohortsAssigned: 0,
          atRiskStudents: 0,
          sessionsThisWeek: 0,
          averageAttendanceRate: 0,
          attendanceRecords: 0,
        },
        assignedCohorts: [],
        recentStudentActivity: [],
      };
    }
    // Their own students: on a track they teach, in a cohort that runs it.
    const students: Prisma.StudentWhereInput = {
      OR: offered.map((row) => ({ cohortId: row.cohort.id, trackId: row.trackId })),
    };
    const week = localWeek(this.clock.now(), this.timeZone);
    const taught = [...new Set(offered.map((row) => row.trackId))];
    const [perCohort, atRisk, sessionsThisWeek, attendance, recentStudentActivity] =
      await Promise.all([
        this.db.student.groupBy({ by: ['cohortId'], where: students, _count: { _all: true } }),
        this.risk.count(students),
        // Meetings this week that they run, are invited to, or that are for a track they teach.
        this.attendance.sessionsTaught(user.id, taught, week.from, week.to),
        this.userIds(students).then((ids) => this.attendance.totals(ids)),
        this.recentActivity(students),
      ]);
    const studentsIn = new Map(perCohort.map((row) => [row.cohortId, row._count._all]));
    const cohorts = new Map<
      string,
      { cohort: (typeof offered)[number]['cohort']; tracks: string[] }
    >();
    for (const row of offered) {
      const entry = cohorts.get(row.cohort.id) ?? { cohort: row.cohort, tracks: [] };
      entry.tracks.push(row.track.name);
      cohorts.set(row.cohort.id, entry);
    }
    return {
      metrics: {
        totalStudents: perCohort.reduce((sum, row) => sum + row._count._all, 0),
        cohortsAssigned: cohorts.size,
        /** Their enrolled students below the attendance minimum or failing their assessments. */
        atRiskStudents: atRisk,
        sessionsThisWeek,
        averageAttendanceRate: percent(attendance.attended, attendance.marked),
        /** Marked places behind the rate: 0 means nothing has been marked, not 0%. */
        attendanceRecords: attendance.marked,
      },
      assignedCohorts: [...cohorts.values()].map(({ cohort, tracks }) => ({
        id: cohort.id,
        name: cohort.name,
        status: cohort.status,
        studentCount: studentsIn.get(cohort.id) ?? 0,
        maxStudents: cohort.maxStudents,
        startDate: cohort.startDate.toISOString(),
        endDate: cohort.endDate.toISOString(),
        progress: this.elapsed(cohort),
        trackName: tracks.join(', '),
      })),
      recentStudentActivity,
    };
  }

  // ── Super admin ────────────────────────────────────────────────────────────

  async superAdmin() {
    const now = this.clock.now();
    const dayAgo = new Date(now.getTime() - DAY_MS);
    const hours = lastHours(now, this.timeZone, 24);
    const [health, trend, errors, total, byRole, byStatus, recentSignups, locked, emails] =
      await Promise.all([
        this.db.$queryRaw<
          { total: number; success: number; client: number; server: number; avg: number | null }[]
        >`
          SELECT COUNT(*)::int AS total,
                 COUNT(*) FILTER (WHERE "status_code" BETWEEN 200 AND 299)::int AS success,
                 COUNT(*) FILTER (WHERE "status_code" BETWEEN 400 AND 499)::int AS client,
                 COUNT(*) FILTER (WHERE "status_code" >= 500)::int AS server,
                 AVG("duration")::float AS avg
          FROM "audit_logs" WHERE "created_at" >= ${dayAgo} AND "method" <> 'GET'`,
        this.db.$queryRaw<{ hour: string; count: number }[]>`
          SELECT to_char(("created_at" AT TIME ZONE 'UTC') AT TIME ZONE ${this.timeZone}, 'YYYY-MM-DD HH24') AS hour,
                 COUNT(*)::int AS count
          FROM "audit_logs" WHERE "created_at" >= ${dayAgo} AND "method" <> 'GET'
          GROUP BY 1`,
        this.db.auditLog.findMany({
          where: { statusCode: { gte: 400 }, method: { not: 'GET' } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 10,
        }),
        this.db.user.count(),
        this.db.user.groupBy({ by: ['role'], _count: { _all: true }, orderBy: { role: 'asc' } }),
        this.db.user.groupBy({
          by: ['status'],
          _count: { _all: true },
          orderBy: { status: 'asc' },
        }),
        this.db.user.count({ where: { createdAt: { gte: new Date(now.getTime() - 7 * DAY_MS) } } }),
        this.db.user.count({ where: { lockedAt: { not: null } } }),
        this.db.emailOutbox.groupBy({
          by: ['status'],
          where: { queuedAt: { gte: new Date(now.getTime() - 30 * DAY_MS) } },
          _count: { _all: true },
        }),
      ]);
    const perHour = new Map(trend.map((row) => [row.hour, row.count]));
    const emailsAt = (...statuses: EmailOutboxStatus[]) =>
      emails
        .filter((row) => statuses.includes(row.status))
        .reduce((sum, row) => sum + row._count._all, 0);
    return {
      // The audit log holds every change (POST, PUT, PATCH, DELETE) and the few reads worth a
      // record, such as a bulk export of students (stored as GET). These figures are about the
      // changes only: an export is not a change, and a large one would skew the response time.
      // So they are neither every request nor every audit row.
      apiHealth: {
        totalRequests: health[0]?.total ?? 0,
        successCount: health[0]?.success ?? 0,
        clientErrors: health[0]?.client ?? 0,
        serverErrors: health[0]?.server ?? 0,
        avgResponseTime: Math.round(health[0]?.avg ?? 0),
      },
      requestTrend: hours.map(({ key, label }) => ({ hour: label, count: perHour.get(key) ?? 0 })),
      recentErrors: errors.map((log) => ({
        id: log.id,
        method: log.method,
        path: log.path,
        statusCode: log.statusCode ?? 0,
        userEmail: log.userEmail,
        createdAt: log.createdAt.toISOString(),
      })),
      users: {
        total,
        byRole: byRole.map((row) => ({ role: row.role, count: row._count._all })),
        byStatus: byStatus.map((row) => ({ status: row.status, count: row._count._all })),
        recentSignups,
        lockedAccounts: locked,
      },
      // Every email of the last 30 days, not only the bulk messages.
      emailHealth: {
        totalSent: emails.reduce((sum, row) => sum + row._count._all, 0),
        successCount: emailsAt(EmailOutboxStatus.SENT),
        failCount: emailsAt(EmailOutboxStatus.FAILED),
        pendingCount: emailsAt(EmailOutboxStatus.QUEUED, EmailOutboxStatus.SENDING),
      },
    };
  }
}
