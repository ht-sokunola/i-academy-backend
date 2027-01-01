import { Inject, Injectable } from '@nestjs/common';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { type PageQueryDto, pagination } from '../../common/dto/pagination.dto';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import {
  AssessmentAssignmentStatus,
  AssessmentDistributionStatus,
  StudentStatus,
} from '../../generated/prisma/enums';
import {
  attendanceRate,
  belowCourseMinimum,
  MeetingAttendance,
} from '../meetings/meeting-attendance.service';
import { StudentSummaryService } from './student-summary.service';

/** Only assessments set for enrolled students count; an applicant's entry test never does. */
const STUDENT_ASSESSMENT = 'track';

export type AtRiskReason =
  | {
      code: 'attendance_below_minimum';
      attended: number;
      marked: number;
      /** Whole percent of marked sessions attended. */
      rate: number;
      /** The course minimum in force (the academy's attendance setting). */
      minimum: number;
      /** How many marked sessions attendance needs before it can flag anyone. */
      minimumMarked: number;
    }
  | {
      code: 'assessments_failed' | 'assessments_missed';
      /** How many assessments this reason is about: failed ones, or missed ones. */
      count: number;
      /** Assessments that are over for this student: passed, failed and missed together. */
      concluded: number;
      /** Whole percent of concluded assessments passed. */
      passRate: number;
      minimum: number;
    };

interface AssessmentTally {
  passed: number;
  failed: number;
  missed: number;
}

interface Measured {
  studentId: string;
  userId: string;
  attendance: { attended: number; marked: number; rate: number } | null;
  assessments: (AssessmentTally & { concluded: number; passRate: number }) | null;
  reasons: AtRiskReason[];
}

/**
 * The one definition of an at-risk student. Nothing is stored: it is worked out on each read
 * from what the meetings and the assessments recorded.
 *
 * An enrolled student is at risk when either is true:
 *  - attendance: they have at least `at_risk_min_marked_sessions` marked sessions and attended
 *    a smaller share of them than the course minimum (`course_min_attendance_percentage`).
 *    Exactly the minimum is not below it. Sessions that were cancelled, have not ended or are
 *    not marked yet count neither way. The check is `belowCourseMinimum`, which the attendance
 *    overview's "below the minimum" list asks too.
 *  - assessments: of the assessments that are over for them, they passed fewer than
 *    `at_risk_min_assessment_pass_percentage` percent. "Failed" is scored and never passed;
 *    "missed" is never scored and no longer open (closed, or its window has passed).
 *
 * All three figures are the academy's attendance settings (super admin only), read on each
 * request.
 *
 * A student with no marked session and no concluded assessment is not measured and is never
 * listed: nothing recorded is not a warning sign. One with fewer marked sessions than the
 * minimum is measured (the figures are shown) but attendance cannot flag them yet. Students who are not enrolled (onboarding,
 * graduated, withdrawn) are left out.
 */
@Injectable()
export class AtRiskService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly attendance: MeetingAttendance,
    private readonly summary: StudentSummaryService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  /** How many of these students are at risk. */
  async count(where: Prisma.StudentWhereInput): Promise<number> {
    return (await this.measure(where)).flagged.length;
  }

  /** The at-risk students among these, the most pressing first, a page at a time. */
  async list(where: Prisma.StudentWhereInput, query: PageQueryDto) {
    const { flagged, counts, thresholds } = await this.measure(where);
    const page = flagged.slice(query.skip, query.skip + query.limit);
    const rows = await this.db.student.findMany({
      where: { id: { in: page.map((entry) => entry.studentId) } },
      select: {
        id: true,
        studentNumber: true,
        status: true,
        user: {
          select: {
            id: true,
            email: true,
            profile: { select: { firstName: true, lastName: true } },
          },
        },
        cohort: { select: { id: true, name: true } },
        track: { select: { id: true, name: true } },
      },
    });
    const names = await this.summary.namesFromApplications(rows);
    const byId = new Map(rows.map((row) => [row.id, row]));
    return {
      students: page.flatMap((entry) => {
        const row = byId.get(entry.studentId);
        if (!row) return [];
        const fallback = names.get(row.user.email);
        return [
          {
            id: row.id,
            studentNumber: row.studentNumber,
            status: row.status,
            user: {
              id: row.user.id,
              email: row.user.email,
              firstName: row.user.profile?.firstName || fallback?.firstName || null,
              lastName: row.user.profile?.lastName || fallback?.lastName || null,
            },
            cohort: row.cohort,
            track: row.track,
            attendance: entry.attendance,
            assessments: entry.assessments,
            reasons: entry.reasons,
          },
        ];
      }),
      pagination: pagination(query, flagged.length),
      counts,
      thresholds,
    };
  }

  /** Every enrolled student matching `where`, measured; `flagged` is sorted for the list. */
  private async measure(where: Prisma.StudentWhereInput) {
    const [students, rules] = await Promise.all([
      this.db.student.findMany({
        where: { AND: [where, { status: StudentStatus.ENROLLED }] },
        select: { id: true, userId: true, studentNumber: true },
      }),
      this.attendance.atRiskRules(),
    ]);
    const userIds = students.map((student) => student.userId);
    const [places, assessments] = await Promise.all([
      this.attendance.perUser(userIds),
      this.assessmentTallies(userIds),
    ]);

    const measured: (Measured & { studentNumber: string })[] = [];
    for (const student of students) {
      const place = places.get(student.userId);
      const rate = place ? attendanceRate(place.attended, place.marked) : null;
      const tally = assessments.get(student.userId);
      const concluded = tally ? tally.passed + tally.failed + tally.missed : 0;
      if (rate === null && !concluded) continue;

      const reasons: AtRiskReason[] = [];
      if (place && rate !== null && belowCourseMinimum(place, rules)) {
        reasons.push({
          code: 'attendance_below_minimum',
          attended: place.attended,
          marked: place.marked,
          rate,
          minimum: rules.courseMinimum,
          minimumMarked: rules.minMarkedSessions,
        });
      }
      const passRate = tally && concluded ? Math.round((tally.passed / concluded) * 100) : null;
      if (tally && passRate !== null && passRate < rules.assessmentPassPercentage) {
        const shortfall = { concluded, passRate, minimum: rules.assessmentPassPercentage };
        if (tally.failed) {
          reasons.push({ code: 'assessments_failed', count: tally.failed, ...shortfall });
        }
        if (tally.missed) {
          reasons.push({ code: 'assessments_missed', count: tally.missed, ...shortfall });
        }
      }
      measured.push({
        studentId: student.id,
        userId: student.userId,
        studentNumber: student.studentNumber,
        attendance: place && rate !== null ? { ...place, rate } : null,
        assessments: tally && passRate !== null ? { ...tally, concluded, passRate } : null,
        reasons,
      });
    }

    // Most reasons first, then the lowest attendance, then a stable order.
    const flagged = measured
      .filter((entry) => entry.reasons.length > 0)
      .sort(
        (a, b) =>
          b.reasons.length - a.reasons.length ||
          (a.attendance?.rate ?? 101) - (b.attendance?.rate ?? 101) ||
          a.studentNumber.localeCompare(b.studentNumber),
      );
    return {
      flagged,
      counts: {
        /** Enrolled students looked at. */
        students: students.length,
        atRisk: flagged.length,
        /** Students with at least one marked session or concluded assessment. */
        measured: measured.length,
        notMeasured: students.length - measured.length,
      },
      thresholds: {
        attendancePercentage: rules.courseMinimum,
        /** Attendance flags nobody with fewer marked sessions than this. */
        minMarkedSessions: rules.minMarkedSessions,
        assessmentPassPercentage: rules.assessmentPassPercentage,
      },
    };
  }

  /** Each person's concluded student assessments. Someone with none is not in the map. */
  private async assessmentTallies(userIds: string[]): Promise<Map<string, AssessmentTally>> {
    const tallies = new Map<string, AssessmentTally>();
    if (!userIds.length) return tallies;
    const now = this.clock.now();
    const theirs: Prisma.AssessmentAssignmentWhereInput = {
      userId: { in: userIds },
      distribution: {
        status: { not: AssessmentDistributionStatus.DRAFT },
        assessment: { variant: STUDENT_ASSESSMENT },
      },
    };
    const [scored, missed] = await Promise.all([
      // `passed` is null until an attempt is scored, then true once any attempt passes.
      this.db.assessmentAssignment.groupBy({
        by: ['userId', 'passed'],
        where: { AND: [theirs, { passed: { not: null } }] },
        _count: { _all: true },
      }),
      // Never scored, and no longer able to be: the worker marks these EXPIRED when it sweeps,
      // and the closed or lapsed distribution says the same before it has.
      this.db.assessmentAssignment.groupBy({
        by: ['userId'],
        where: {
          AND: [
            theirs,
            { passed: null },
            {
              OR: [
                { status: AssessmentAssignmentStatus.EXPIRED },
                {
                  status: AssessmentAssignmentStatus.ASSIGNED,
                  distribution: {
                    OR: [
                      { status: AssessmentDistributionStatus.CLOSED },
                      { availableUntil: { lt: now } },
                    ],
                  },
                },
              ],
            },
          ],
        },
        _count: { _all: true },
      }),
    ]);
    const of = (userId: string) => {
      const tally = tallies.get(userId) ?? { passed: 0, failed: 0, missed: 0 };
      tallies.set(userId, tally);
      return tally;
    };
    for (const row of scored) {
      if (!row.userId) continue;
      of(row.userId)[row.passed ? 'passed' : 'failed'] += row._count._all;
    }
    for (const row of missed) {
      if (!row.userId) continue;
      of(row.userId).missed += row._count._all;
    }
    return tallies;
  }
}
