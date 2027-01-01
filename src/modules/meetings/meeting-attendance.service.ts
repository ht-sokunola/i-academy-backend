import { Inject, Injectable } from '@nestjs/common';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { Prisma } from '../../generated/prisma/client';

/**
 * The one definition of a place that counts towards attendance: someone invited to a meeting
 * (not its organiser) that has ended and was not cancelled, who has been marked present or
 * absent. A place nobody has marked counts neither for nor against anyone. The attendance
 * overview, the students list, a student's own register and the reports all count these.
 */
export const countedPlace = (now: Date) =>
  ({
    role: { not: 'organizer' },
    attended: { not: null },
    meeting: { status: { not: 'cancelled' }, endTime: { lte: now } },
  }) satisfies Prisma.MeetingParticipantWhereInput;

/**
 * The share of their marked sessions a student must attend across the course, until an admin
 * saves another figure in the academy's attendance settings.
 */
export const DEFAULT_COURSE_MIN_ATTENDANCE_PERCENTAGE = 75;
/**
 * How many marked sessions a student needs before attendance can count against them. Below
 * this, one absence out of one session would read as "0%" and flag someone on their first week.
 */
export const DEFAULT_AT_RISK_MIN_MARKED_SESSIONS = 3;
/**
 * The share of their concluded assessments a student must have passed; below it they are at
 * risk. Kept with the attendance rules because the two together are the at-risk definition.
 */
export const DEFAULT_AT_RISK_MIN_ASSESSMENT_PASS_PERCENTAGE = 50;
/** The row of `meeting_attendance_settings` that holds the academy-wide rules. */
export const GLOBAL_ATTENDANCE_SCOPE = 'global';

/** Attended out of marked. */
export interface AttendanceTally {
  attended: number;
  marked: number;
}

/** One session on a person's register. */
export interface AttendedSession {
  meetingId: string;
  title: string;
  startTime: Date;
  endTime: Date;
  timezone: string;
  attended: boolean;
  joinTime: Date | null;
  leaveTime: Date | null;
}

/**
 * Attended as a whole percentage of marked; null when nothing is marked. Every "below the
 * minimum" comparison uses this rounded figure, so two screens never disagree about a student.
 */
export const attendanceRate = (attended: number, marked: number): number | null =>
  marked ? Math.round((attended / marked) * 100) : null;

/** The academy-wide figures that decide who is at risk. A meeting's override never changes them. */
export interface AtRiskRules {
  /** `course_min_attendance_percentage`. */
  courseMinimum: number;
  /** `at_risk_min_marked_sessions`. */
  minMarkedSessions: number;
  /** `at_risk_min_assessment_pass_percentage`. */
  assessmentPassPercentage: number;
}

/**
 * The one attendance check: enough marked sessions to judge by, and a rounded rate below the
 * course minimum. Exactly the minimum is not below it. The at-risk list and the attendance
 * overview's "below the minimum" list both ask this, so they cannot disagree about a student.
 */
export const belowCourseMinimum = (
  tally: AttendanceTally,
  rules: Pick<AtRiskRules, 'courseMinimum' | 'minMarkedSessions'>,
): boolean => {
  const rate = attendanceRate(tally.attended, tally.marked);
  return rate !== null && tally.marked >= rules.minMarkedSessions && rate < rules.courseMinimum;
};

const NONE: AttendanceTally = { attended: 0, marked: 0 };

/**
 * Attendance as the meetings recorded it, for other modules to read. It only counts the
 * verdicts already saved on each participant; who may see whose is the caller's business.
 */
@Injectable()
export class MeetingAttendance extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  /**
   * The at-risk figures in force: the academy's saved ones, else the defaults. A meeting's own
   * override never changes them.
   */
  async atRiskRules(): Promise<AtRiskRules> {
    const row = await this.db.meetingAttendanceSetting.findUnique({
      where: { scopeKey: GLOBAL_ATTENDANCE_SCOPE },
      select: { values: true },
    });
    const saved = (row?.values ?? {}) as Record<string, unknown>;
    const number = (key: string, fallback: number): number => {
      const value = saved[key];
      return typeof value === 'number' ? value : fallback;
    };
    return {
      courseMinimum: number(
        'course_min_attendance_percentage',
        DEFAULT_COURSE_MIN_ATTENDANCE_PERCENTAGE,
      ),
      minMarkedSessions: number('at_risk_min_marked_sessions', DEFAULT_AT_RISK_MIN_MARKED_SESSIONS),
      assessmentPassPercentage: number(
        'at_risk_min_assessment_pass_percentage',
        DEFAULT_AT_RISK_MIN_ASSESSMENT_PASS_PERCENTAGE,
      ),
    };
  }

  /** Each person's tally, by user id. Someone with no marked place is not in the map. */
  async perUser(userIds: string[]): Promise<Map<string, AttendanceTally>> {
    const tallies = new Map<string, AttendanceTally>();
    if (!userIds.length) return tallies;
    const rows = await this.db.meetingParticipant.groupBy({
      by: ['userId', 'attended'],
      where: { AND: [countedPlace(this.clock.now()), { userId: { in: userIds } }] },
      _count: { _all: true },
    });
    for (const row of rows) {
      if (!row.userId) continue;
      const tally = tallies.get(row.userId) ?? { ...NONE };
      tally.marked += row._count._all;
      if (row.attended) tally.attended += row._count._all;
      tallies.set(row.userId, tally);
    }
    return tallies;
  }

  /** These people's places taken together. */
  async totals(userIds: string[]): Promise<AttendanceTally> {
    const total = { ...NONE };
    for (const tally of (await this.perUser(userIds)).values()) {
      total.attended += tally.attended;
      total.marked += tally.marked;
    }
    return total;
  }

  /**
   * These people's places by the week their meeting started (Monday, on the clock of
   * `timeZone`, as "2027-01-18"), for meetings that started on or after `since`. Oldest first;
   * a week with nothing marked is left out.
   */
  async weekly(
    userIds: string[],
    since: Date,
    timeZone: string,
  ): Promise<(AttendanceTally & { week: string })[]> {
    if (!userIds.length) return [];
    // The same conditions as `countedPlace`, written out for a query Prisma cannot group.
    return this.db.$queryRaw<(AttendanceTally & { week: string })[]>`
      SELECT to_char(date_trunc('week', (m."start_time" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}), 'YYYY-MM-DD') AS week,
             COUNT(*)::int AS marked,
             COUNT(*) FILTER (WHERE mp."attended")::int AS attended
      FROM "meeting_participants" mp
      JOIN "meetings" m ON m."id" = mp."meeting_id"
      WHERE mp."role" <> 'organizer' AND mp."attended" IS NOT NULL
        AND m."status" <> 'cancelled' AND m."end_time" <= ${this.clock.now()}
        AND m."start_time" >= ${since}
        AND mp."user_id" = ANY(${userIds}::uuid[])
      GROUP BY 1
      ORDER BY 1`;
  }

  /** One person's marked sessions, newest first, a page at a time. */
  async sessions(
    userId: string,
    options: { attended?: boolean; skip: number; take: number },
  ): Promise<{ sessions: AttendedSession[]; total: number }> {
    const where: Prisma.MeetingParticipantWhereInput = {
      AND: [
        countedPlace(this.clock.now()),
        { userId },
        ...(options.attended === undefined ? [] : [{ attended: options.attended }]),
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.meetingParticipant.findMany({
        where,
        select: {
          attended: true,
          joinTime: true,
          leaveTime: true,
          meeting: {
            select: { id: true, title: true, startTime: true, endTime: true, timezone: true },
          },
        },
        orderBy: [{ meeting: { startTime: 'desc' } }, { meetingId: 'desc' }],
        skip: options.skip,
        take: options.take,
      }),
      this.db.meetingParticipant.count({ where }),
    ]);
    return {
      sessions: rows.map((row) => ({
        meetingId: row.meeting.id,
        title: row.meeting.title,
        startTime: row.meeting.startTime,
        endTime: row.meeting.endTime,
        timezone: row.meeting.timezone,
        attended: row.attended === true,
        joinTime: row.joinTime,
        leaveTime: row.leaveTime,
      })),
      total,
    };
  }

  /**
   * The latest marks among these people, by when their meeting ended, newest first. For an
   * activity feed: a mark carries no time of its own, so the meeting's end stands in for it.
   */
  async latest(
    userIds: string[],
    take: number,
  ): Promise<
    { meetingId: string; userId: string; title: string; endTime: Date; attended: boolean }[]
  > {
    if (!userIds.length) return [];
    const rows = await this.db.meetingParticipant.findMany({
      where: { AND: [countedPlace(this.clock.now()), { userId: { in: userIds } }] },
      select: {
        userId: true,
        attended: true,
        meeting: { select: { id: true, title: true, endTime: true } },
      },
      orderBy: [{ meeting: { endTime: 'desc' } }, { meetingId: 'desc' }, { email: 'asc' }],
      take,
    });
    return rows.flatMap((row) =>
      row.userId
        ? [
            {
              meetingId: row.meeting.id,
              userId: row.userId,
              title: row.meeting.title,
              endTime: row.meeting.endTime,
              attended: row.attended === true,
            },
          ]
        : [],
    );
  }

  /** The next meetings someone is invited to that have not ended or been cancelled. */
  async upcomingFor(userId: string, take: number) {
    return this.db.meeting.findMany({
      where: {
        status: { not: 'cancelled' },
        endTime: { gt: this.clock.now() },
        participants: { some: { userId, role: { not: 'organizer' } } },
      },
      select: { id: true, title: true, startTime: true, endTime: true, timezone: true },
      orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
      take,
    });
  }

  /**
   * How many meetings start in a period for someone who teaches: the ones they organise, are
   * invited to, or that are for a track they teach. Cancelled meetings are left out.
   */
  async sessionsTaught(userId: string, trackIds: string[], from: Date, to: Date): Promise<number> {
    return this.db.meeting.count({
      where: {
        status: { not: 'cancelled' },
        startTime: { gte: from, lt: to },
        OR: [
          { organizerId: userId },
          { participants: { some: { userId } } },
          ...(trackIds.length ? [{ trackId: { in: trackIds } }] : []),
        ],
      },
    });
  }
}
