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
  CohortStatus,
  EnrollmentStatus,
  StudentStatus,
} from '../../generated/prisma/enums';
import { lastMonths } from '../dashboard/academy-time';
import { type AttendanceTally, MeetingAttendance } from '../meetings/meeting-attendance.service';
import type { ReportsQueryDto } from './reports.dto';

const S = ApplicationStatus;
const ASSESSED = [
  S.ASSESSMENT_SUBMITTED,
  S.AWAITING_ADMISSION,
  S.ADMISSION_OFFERED,
  S.ADMISSION_ACCEPTED,
];
/**
 * Each stage counts everyone who reached it, so the funnel only ever narrows. The stages are
 * about applications. The last one is an accepted admission offer, which is not the same as
 * being enrolled: across this report "enrolled" always means a student whose status is
 * ENROLLED (`metrics.enrolledStudents`), and someone who has accepted may still be onboarding.
 */
const FUNNEL: { stage: string; statuses: ApplicationStatus[] }[] = [
  { stage: 'Applications received', statuses: Object.values(S) },
  {
    stage: 'Under review',
    statuses: [S.REVIEWING, S.APPROVED, S.ASSESSMENT_SCHEDULED, ...ASSESSED],
  },
  { stage: 'Assessed', statuses: ASSESSED },
  { stage: 'Offers extended', statuses: [S.ADMISSION_OFFERED, S.ADMISSION_ACCEPTED] },
  { stage: 'Admission accepted', statuses: [S.ADMISSION_ACCEPTED] },
];
/** Best band first. The portal colours them by position. */
const GRADES = [
  { grade: 'A (90-100)', key: 'a' },
  { grade: 'B (80-89)', key: 'b' },
  { grade: 'C (70-79)', key: 'c' },
  { grade: 'D (60-69)', key: 'd' },
  { grade: 'F (<60)', key: 'f' },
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
    private readonly attendance: MeetingAttendance,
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

  /** The user ids of the students in scope, which is how meeting attendance knows them. */
  private async userIds(scope: Scope): Promise<string[]> {
    const rows = await this.db.student.findMany({
      where: this.students(scope),
      select: { userId: true },
    });
    return rows.map((row) => row.userId);
  }

  private async metrics(scope: Scope) {
    const students = this.students(scope);
    const records = { enrollment: { student: students } };
    const [enrolledStudents, attendance, enrollments, grade] = await Promise.all([
      this.db.student.count({ where: { ...students, status: StudentStatus.ENROLLED } }),
      // Attendance is what the meetings recorded for these students.
      this.userIds(scope).then((ids) => this.attendance.totals(ids)),
      this.db.enrollment.groupBy({
        by: ['status'],
        where: { student: students },
        _count: { _all: true },
      }),
      this.db.progressSnapshot.aggregate({
        where: records,
        _avg: { score: true },
        _count: { score: true },
      }),
    ]);
    const total = (rows: { _count: { _all: number } }[]) =>
      rows.reduce((sum, row) => sum + row._count._all, 0);
    // Each rate comes with the number of records behind it: a rate of 0 over 0 records means
    // nothing has been recorded, not that nobody attended or passed.
    return {
      /** Students whose status is ENROLLED: the one meaning of "enrolled" in this report. */
      enrolledStudents,
      avgCompletionRate: percent(
        total(enrollments.filter((row) => row.status === EnrollmentStatus.COMPLETED)),
        total(enrollments),
      ),
      enrollments: total(enrollments),
      avgGrade: oneDecimal(grade._avg.score),
      gradedRecords: grade._count.score,
      overallAttendanceRate: percent(attendance.attended, attendance.marked),
      attendanceRecords: attendance.marked,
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
      applicationFunnel: FUNNEL.map(({ stage, statuses }) => ({ stage, value: at(statuses) })),
      applicationStatus: Object.values(S)
        .map((status) => ({ status, count: counts.get(status) ?? 0 }))
        .filter((item) => item.count > 0),
    };
  }

  /**
   * Applications received each month for the last six months, and how many of those have since
   * had their admission offer accepted (`accepted`, the funnel's last stage, counted by the
   * month the application came in).
   */
  private async applicationTrend(scope: Scope) {
    const months = lastMonths(this.clock.now(), this.timeZone, 6);
    const since = new Date(this.clock.now().getTime() - 190 * DAY_MS);
    const rows = await this.db.$queryRaw<
      { month: string; applications: number; accepted: number }[]
    >`
      SELECT to_char((a."submitted_at" AT TIME ZONE 'UTC') AT TIME ZONE ${this.timeZone}, 'YYYY-MM') AS month,
             COUNT(*)::int AS applications,
             COUNT(*) FILTER (WHERE a."status" = 'ADMISSION_ACCEPTED')::int AS accepted
      FROM "applications" a
      WHERE a."submitted_at" >= ${since}
        AND ${scope.cohortId ? Prisma.sql`a."cohort_id" = ${scope.cohortId}::uuid` : Prisma.sql`TRUE`}
        AND ${scope.trackIds ? Prisma.sql`a."track_id" = ANY(${scope.trackIds}::uuid[])` : Prisma.sql`TRUE`}
      GROUP BY 1`;
    const byMonth = new Map(rows.map((row) => [row.month, row]));
    return months.map(({ key, label }) => ({
      month: label,
      applications: byMonth.get(key)?.applications ?? 0,
      accepted: byMonth.get(key)?.accepted ?? 0,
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
              graded: number;
              avg: number | null;
            }[]
          >`
            SELECT s."cohort_id",
                   COUNT(DISTINCT e."id")::int AS enrollments,
                   COUNT(DISTINCT e."id") FILTER (WHERE e."status" = 'COMPLETED')::int AS completed,
                   COUNT(p."id")::int AS snapshots,
                   COUNT(p."id") FILTER (WHERE p."status" = 'COMPLETED')::int AS done,
                   COUNT(p."score")::int AS graded,
                   AVG(p."score")::float AS avg
            FROM "students" s
            JOIN "enrollments" e ON e."student_id" = s."id"
            LEFT JOIN "progress_snapshots" p ON p."enrollment_id" = e."id"
            WHERE s."cohort_id" = ANY(${ids}::uuid[]) AND ${inTracks}
            GROUP BY s."cohort_id"`,
          this.cohortAttendance(ids, tracks),
        ])
      : [[], new Map<string, AttendanceTally>()];
    const progressOf = new Map(progress.map((row) => [row.cohort_id, row]));
    return {
      progress: shown.map((cohort) => {
        const row = progressOf.get(cohort.id);
        return {
          cohort: cohort.name,
          progress: wholePercent(row?.done ?? 0, row?.snapshots ?? 0),
          /** Milestone records behind `progress`; none means nothing has been recorded. */
          progressRecords: row?.snapshots ?? 0,
          completion: wholePercent(row?.completed ?? 0, row?.enrollments ?? 0),
          enrollments: row?.enrollments ?? 0,
          avgGrade: oneDecimal(row?.avg ?? null),
          gradedRecords: row?.graded ?? 0,
        };
      }),
      attendance: shown.map((cohort) => {
        const row = attendance.get(cohort.id);
        return {
          cohort: cohort.name,
          rate: percent(row?.attended ?? 0, row?.marked ?? 0),
          /** Marked places behind `rate`; none means nothing has been marked. */
          records: row?.marked ?? 0,
          target: ATTENDANCE_TARGET,
        };
      }),
      options: [...cohorts].reverse().map(({ id, name }) => ({ id, name })),
    };
  }

  /** Each cohort's students' places at meetings, taken together (in these tracks, if any). */
  private async cohortAttendance(
    cohortIds: string[],
    tracks: string[] | null,
  ): Promise<Map<string, AttendanceTally>> {
    const students = await this.db.student.findMany({
      where: { cohortId: { in: cohortIds }, ...(tracks ? { trackId: { in: tracks } } : {}) },
      select: { userId: true, cohortId: true },
    });
    const perUser = await this.attendance.perUser(students.map((student) => student.userId));
    const perCohort = new Map<string, AttendanceTally>();
    for (const student of students) {
      const own = perUser.get(student.userId);
      if (!own || !student.cohortId) continue;
      const tally = perCohort.get(student.cohortId) ?? { attended: 0, marked: 0 };
      tally.attended += own.attended;
      tally.marked += own.marked;
      perCohort.set(student.cohortId, tally);
    }
    return perCohort;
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

  /**
   * Attendance rate per week (Monday to Sunday, academy time) over the last eight weeks, from
   * the meetings that started in each week.
   */
  private async attendanceTrend(scope: Scope) {
    const since = new Date(this.clock.now().getTime() - 56 * DAY_MS);
    const rows = await this.attendance.weekly(await this.userIds(scope), since, this.timeZone);
    return rows.map((row, index) => ({
      period: `Week ${index + 1}`,
      weekStart: row.week,
      rate: percent(row.attended, row.marked),
      records: row.marked,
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
    return GRADES.map(({ grade, key }) => ({ grade, count: rows[0]?.[key] ?? 0 }));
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
