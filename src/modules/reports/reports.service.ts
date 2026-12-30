import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import type { EmailConfig } from '../../config';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { Prisma } from '../../generated/prisma/client';
import {
  ApplicationStatus,
  AttendanceStatus,
  CohortStatus,
  EnrollmentStatus,
  StudentStatus,
} from '../../generated/prisma/enums';
import { lastMonths } from '../dashboard/academy-time';
import type { ReportsQueryDto } from './reports.dto';

const S = ApplicationStatus;
const STATUS_COLOURS: Record<string, string> = {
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
const ASSESSED = [
  S.ASSESSMENT_SUBMITTED,
  S.AWAITING_ADMISSION,
  S.ADMISSION_OFFERED,
  S.ADMISSION_ACCEPTED,
];
/** Each stage counts everyone who reached it, so the funnel only ever narrows. */
const FUNNEL: { stage: string; fill: string; statuses: ApplicationStatus[] }[] = [
  { stage: 'Applications Received', fill: '#3b82f6', statuses: Object.values(S) },
  {
    stage: 'Under Review',
    fill: '#8b5cf6',
    statuses: [S.REVIEWING, S.APPROVED, S.ASSESSMENT_SCHEDULED, ...ASSESSED],
  },
  { stage: 'Assessed', fill: '#10b981', statuses: ASSESSED },
  {
    stage: 'Offers Extended',
    fill: '#f59e0b',
    statuses: [S.ADMISSION_OFFERED, S.ADMISSION_ACCEPTED],
  },
  { stage: 'Enrolled', fill: '#ef4444', statuses: [S.ADMISSION_ACCEPTED] },
];
const GRADES = [
  { grade: 'A (90-100)', color: '#10b981', key: 'a' },
  { grade: 'B (80-89)', color: '#3b82f6', key: 'b' },
  { grade: 'C (70-79)', color: '#f59e0b', key: 'c' },
  { grade: 'D (60-69)', color: '#ef4444', key: 'd' },
  { grade: 'F (<60)', color: '#6b7280', key: 'f' },
] as const;
const PASS_MARK = 60;
const ATTENDANCE_TARGET = 85;
const DAY_MS = 86_400_000;

/** What the figures cover: one cohort or all, and every track (`null`) or only some. */
interface Scope {
  cohortId?: string;
  trackIds: string[] | null;
}

const percent = (part: number, whole: number) =>
  whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0;
const wholePercent = (part: number, whole: number) =>
  whole > 0 ? Math.round((part / whole) * 100) : 0;
const oneDecimal = (value: number | null) => Math.round((value ?? 0) * 10) / 10;

@Injectable()
export class ReportsService extends PrismaRepository {
  private readonly timeZone: string;

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService,
  ) {
    super(txHost);
    this.timeZone = config.getOrThrow<EmailConfig>('email').timezone;
  }

  async get(query: ReportsQueryDto, user: AuthenticatedUser) {
    const scope = await this.scope(query, user);
    const [
      metrics,
      applications,
      applicationTrend,
      cohortFigures,
      studentDistribution,
      attendanceTrend,
      gradeDistribution,
      assessmentPerformance,
    ] = await Promise.all([
      this.metrics(scope),
      this.applications(scope),
      this.applicationTrend(scope),
      this.cohortFigures(scope),
      this.studentDistribution(scope),
      this.attendanceTrend(scope),
      this.gradeDistribution(scope),
      this.assessmentPerformance(scope),
    ]);
    return {
      metrics,
      ...applications,
      applicationTrend,
      cohortProgress: cohortFigures.progress,
      studentDistribution,
      attendanceTrend,
      cohortAttendance: cohortFigures.attendance,
      gradeDistribution,
      assessmentPerformance,
      cohorts: cohortFigures.options,
    };
  }

  /** Admins may look at anything. Trainers and tutors only at tracks they teach. */
  private async scope(query: ReportsQueryDto, user: AuthenticatedUser): Promise<Scope> {
    if (ADMIN_ROLES.includes(user.role)) {
      return { cohortId: query.cohortId, trackIds: query.trackId ? [query.trackId] : null };
    }
    const taught = await this.db.trackTutor.findMany({
      where: { tutor: { userId: user.id } },
      select: { trackId: true },
    });
    const own = taught.map((row) => row.trackId);
    if (query.trackId && !own.includes(query.trackId)) {
      throw DomainError.forbidden('You can only see reports for tracks you teach.');
    }
    return { cohortId: query.cohortId, trackIds: query.trackId ? [query.trackId] : own };
  }

  private students(scope: Scope): Prisma.StudentWhereInput {
    return {
      ...(scope.cohortId ? { cohortId: scope.cohortId } : {}),
      ...(scope.trackIds ? { trackId: { in: scope.trackIds } } : {}),
    };
  }

  /** The same scope for hand-written SQL, on a `students` table aliased `s`. Always parameters. */
  private studentsSql(scope: Scope): Prisma.Sql {
    return Prisma.join(
      [
        Prisma.sql`TRUE`,
        ...(scope.cohortId ? [Prisma.sql`s."cohort_id" = ${scope.cohortId}::uuid`] : []),
        ...(scope.trackIds ? [Prisma.sql`s."track_id" = ANY(${scope.trackIds}::uuid[])`] : []),
      ],
      ' AND ',
    );
  }

  private async metrics(scope: Scope) {
    const students = this.students(scope);
    const records = { enrollment: { student: students } };
    const [totalStudents, attendance, enrollments, grade] = await Promise.all([
      this.db.student.count({ where: { ...students, status: StudentStatus.ENROLLED } }),
      this.db.attendanceRecord.groupBy({ by: ['status'], where: records, _count: { _all: true } }),
      this.db.enrollment.groupBy({
        by: ['status'],
        where: { student: students },
        _count: { _all: true },
      }),
      this.db.progressSnapshot.aggregate({ where: records, _avg: { score: true } }),
    ]);
    const total = (rows: { _count: { _all: number } }[]) =>
      rows.reduce((sum, row) => sum + row._count._all, 0);
    const attended = attendance.filter(
      (row) => row.status === AttendanceStatus.PRESENT || row.status === AttendanceStatus.LATE,
    );
    return {
      totalStudents,
      avgCompletionRate: percent(
        total(enrollments.filter((row) => row.status === EnrollmentStatus.COMPLETED)),
        total(enrollments),
      ),
      avgGrade: oneDecimal(grade._avg.score),
      overallAttendanceRate: percent(total(attended), total(attendance)),
    };
  }

  private applicationScope(scope: Scope): Prisma.ApplicationWhereInput {
    return {
      ...(scope.cohortId ? { cohortId: scope.cohortId } : {}),
      ...(scope.trackIds ? { trackId: { in: scope.trackIds } } : {}),
    };
  }

  private async applications(scope: Scope) {
    const rows = await this.db.application.groupBy({
      by: ['status'],
      where: this.applicationScope(scope),
      _count: { _all: true },
    });
    const counts = new Map(rows.map((row) => [row.status, row._count._all]));
    const at = (statuses: ApplicationStatus[]) =>
      statuses.reduce((sum, status) => sum + (counts.get(status) ?? 0), 0);
    return {
      applicationFunnel: FUNNEL.map(({ stage, fill, statuses }) => ({
        stage,
        value: at(statuses),
        fill,
      })),
      applicationStatus: Object.values(S)
        .map((status) => ({
          status,
          count: counts.get(status) ?? 0,
          color: STATUS_COLOURS[status] ?? '#9ca3af',
        }))
        .filter((item) => item.count > 0),
    };
  }

  /** Applications received, and how many of them went on to enrol, for the last six months. */
  private async applicationTrend(scope: Scope) {
    const months = lastMonths(this.clock.now(), this.timeZone, 6);
    const since = new Date(this.clock.now().getTime() - 190 * DAY_MS);
    const rows = await this.db.$queryRaw<
      { month: string; applications: number; enrolled: number }[]
    >`
      SELECT to_char((a."submitted_at" AT TIME ZONE 'UTC') AT TIME ZONE ${this.timeZone}, 'YYYY-MM') AS month,
             COUNT(*)::int AS applications,
             COUNT(*) FILTER (WHERE a."status" = 'ADMISSION_ACCEPTED')::int AS enrolled
      FROM "applications" a
      WHERE a."submitted_at" >= ${since}
        AND ${scope.cohortId ? Prisma.sql`a."cohort_id" = ${scope.cohortId}::uuid` : Prisma.sql`TRUE`}
        AND ${scope.trackIds ? Prisma.sql`a."track_id" = ANY(${scope.trackIds}::uuid[])` : Prisma.sql`TRUE`}
      GROUP BY 1`;
    const byMonth = new Map(rows.map((row) => [row.month, row]));
    return months.map(({ key, label }) => ({
      month: label,
      applications: byMonth.get(key)?.applications ?? 0,
      enrolled: byMonth.get(key)?.enrolled ?? 0,
    }));
  }

  /**
   * Progress, completion, grades and attendance for each running or upcoming cohort (ten at
   * most), and the list of those cohorts for the page's filter. These compare cohorts, so the
   * cohort chosen in the filter does not narrow them; the tracks do.
   */
  private async cohortFigures(scope: Scope) {
    const tracks = scope.trackIds;
    const cohorts = await this.db.cohort.findMany({
      where: {
        status: { in: [CohortStatus.ACTIVE, CohortStatus.UPCOMING] },
        ...(tracks ? { tracks: { some: { trackId: { in: tracks } } } } : {}),
      },
      select: { id: true, name: true, startDate: true },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    });
    const shown = cohorts.slice(0, 10);
    const ids = shown.map((cohort) => cohort.id);
    const inTracks = tracks ? Prisma.sql`s."track_id" = ANY(${tracks}::uuid[])` : Prisma.sql`TRUE`;
    const [progress, attendance] = ids.length
      ? await Promise.all([
          this.db.$queryRaw<
            {
              cohort_id: string;
              enrollments: number;
              completed: number;
              snapshots: number;
              done: number;
              avg: number | null;
            }[]
          >`
            SELECT s."cohort_id",
                   COUNT(DISTINCT e."id")::int AS enrollments,
                   COUNT(DISTINCT e."id") FILTER (WHERE e."status" = 'COMPLETED')::int AS completed,
                   COUNT(p."id")::int AS snapshots,
                   COUNT(p."id") FILTER (WHERE p."status" = 'COMPLETED')::int AS done,
                   AVG(p."score")::float AS avg
            FROM "students" s
            JOIN "enrollments" e ON e."student_id" = s."id"
            LEFT JOIN "progress_snapshots" p ON p."enrollment_id" = e."id"
            WHERE s."cohort_id" = ANY(${ids}::uuid[]) AND ${inTracks}
            GROUP BY s."cohort_id"`,
          this.db.$queryRaw<{ cohort_id: string; total: number; attended: number }[]>`
            SELECT s."cohort_id",
                   COUNT(*)::int AS total,
                   COUNT(*) FILTER (WHERE r."status" IN ('PRESENT', 'LATE'))::int AS attended
            FROM "students" s
            JOIN "enrollments" e ON e."student_id" = s."id"
            JOIN "attendance_records" r ON r."enrollment_id" = e."id"
            WHERE s."cohort_id" = ANY(${ids}::uuid[]) AND ${inTracks}
            GROUP BY s."cohort_id"`,
        ])
      : [[], []];
    const progressOf = new Map(progress.map((row) => [row.cohort_id, row]));
    const attendanceOf = new Map(attendance.map((row) => [row.cohort_id, row]));
    return {
      progress: shown.map((cohort) => {
        const row = progressOf.get(cohort.id);
        return {
          cohort: cohort.name,
          progress: wholePercent(row?.done ?? 0, row?.snapshots ?? 0),
          completion: wholePercent(row?.completed ?? 0, row?.enrollments ?? 0),
          avgGrade: oneDecimal(row?.avg ?? null),
        };
      }),
      attendance: shown.map((cohort) => {
        const row = attendanceOf.get(cohort.id);
        return {
          cohort: cohort.name,
          rate: percent(row?.attended ?? 0, row?.total ?? 0),
          target: ATTENDANCE_TARGET,
        };
      }),
      options: [...cohorts].reverse().map(({ id, name }) => ({ id, name })),
    };
  }

  /** How many enrolments are a quarter, half, three quarters or fully through their milestones. */
  private async studentDistribution(scope: Scope) {
    const rows = await this.db.$queryRaw<{ q1: number; q2: number; q3: number; q4: number }[]>`
      WITH done AS (
        SELECT CASE WHEN COUNT(p."id") = 0 THEN 0
                    ELSE ROUND(100.0 * COUNT(p."id") FILTER (WHERE p."status" = 'COMPLETED') / COUNT(p."id"))
               END AS pct
        FROM "enrollments" e
        JOIN "students" s ON s."id" = e."student_id"
        LEFT JOIN "progress_snapshots" p ON p."enrollment_id" = e."id"
        WHERE ${this.studentsSql(scope)}
        GROUP BY e."id"
      )
      SELECT COUNT(*) FILTER (WHERE pct <= 25)::int AS q1,
             COUNT(*) FILTER (WHERE pct BETWEEN 26 AND 50)::int AS q2,
             COUNT(*) FILTER (WHERE pct BETWEEN 51 AND 75)::int AS q3,
             COUNT(*) FILTER (WHERE pct >= 76)::int AS q4
      FROM done`;
    const row = rows[0] ?? { q1: 0, q2: 0, q3: 0, q4: 0 };
    return [
      { range: '0-25%', count: row.q1 },
      { range: '26-50%', count: row.q2 },
      { range: '51-75%', count: row.q3 },
      { range: '76-100%', count: row.q4 },
    ];
  }

  /** Attendance rate per week (Monday to Sunday, academy time) over the last eight weeks. */
  private async attendanceTrend(scope: Scope) {
    const since = new Date(this.clock.now().getTime() - 56 * DAY_MS);
    const rows = await this.db.$queryRaw<{ week: string; total: number; attended: number }[]>`
      SELECT to_char(date_trunc('week', (r."session_date" AT TIME ZONE 'UTC') AT TIME ZONE ${this.timeZone}), 'YYYY-MM-DD') AS week,
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE r."status" IN ('PRESENT', 'LATE'))::int AS attended
      FROM "attendance_records" r
      JOIN "enrollments" e ON e."id" = r."enrollment_id"
      JOIN "students" s ON s."id" = e."student_id"
      WHERE r."session_date" >= ${since} AND r."session_date" <= ${this.clock.now()}
        AND ${this.studentsSql(scope)}
      GROUP BY 1
      ORDER BY 1`;
    return rows.map((row, index) => ({
      period: `Week ${index + 1}`,
      weekStart: row.week,
      rate: percent(row.attended, row.total),
    }));
  }

  private async gradeDistribution(scope: Scope) {
    const rows = await this.db.$queryRaw<Record<'a' | 'b' | 'c' | 'd' | 'f', number>[]>`
      SELECT COUNT(*) FILTER (WHERE p."score" >= 90)::int AS a,
             COUNT(*) FILTER (WHERE p."score" >= 80 AND p."score" < 90)::int AS b,
             COUNT(*) FILTER (WHERE p."score" >= 70 AND p."score" < 80)::int AS c,
             COUNT(*) FILTER (WHERE p."score" >= 60 AND p."score" < 70)::int AS d,
             COUNT(*) FILTER (WHERE p."score" < 60)::int AS f
      FROM "progress_snapshots" p
      JOIN "enrollments" e ON e."id" = p."enrollment_id"
      JOIN "students" s ON s."id" = e."student_id"
      WHERE p."score" IS NOT NULL AND ${this.studentsSql(scope)}`;
    return GRADES.map(({ grade, color, key }) => ({ grade, count: rows[0]?.[key] ?? 0, color }));
  }

  /** Average score and pass rate for each milestone that has been marked (fifty at most). */
  private async assessmentPerformance(scope: Scope) {
    const rows = await this.db.$queryRaw<
      { milestone: string; avg: number; total: number; passed: number }[]
    >`
      SELECT p."milestone",
             AVG(p."score")::float AS avg,
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE p."score" >= ${PASS_MARK})::int AS passed
      FROM "progress_snapshots" p
      JOIN "enrollments" e ON e."id" = p."enrollment_id"
      JOIN "students" s ON s."id" = e."student_id"
      WHERE p."score" IS NOT NULL AND ${this.studentsSql(scope)}
      GROUP BY p."milestone"
      ORDER BY p."milestone"
      LIMIT 50`;
    return rows.map((row) => ({
      module: row.milestone,
      avgScore: oneDecimal(row.avg),
      passRate: percent(row.passed, row.total),
    }));
  }
}
