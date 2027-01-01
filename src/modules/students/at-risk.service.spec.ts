import type { PageQueryDto } from '../../common/dto/pagination.dto';
import type { PrismaTxHost } from '../../core/prisma/prisma.repository';
import { belowCourseMinimum, MeetingAttendance } from '../meetings/meeting-attendance.service';
import { AtRiskService } from './at-risk.service';
import { StudentSummaryService } from './student-summary.service';

const NOW = new Date('2027-01-20T11:00:00.000Z');
const clock = { now: () => NOW };
const userOf = (index: number) => `00000000-0000-7000-8000-${String(index).padStart(12, '0')}`;

/**
 * A database that answers from fixed rows and writes down every query it is asked, as
 * `model.method`. Enough of Prisma for the at-risk computation and nothing more.
 */
function fakeDatabase(students: number, settings: Record<string, number> = {}) {
  const queries: string[] = [];
  const studentRows = Array.from({ length: students }, (_, index) => ({
    id: `student-${index}`,
    userId: userOf(index),
    studentNumber: `STU-${String(index).padStart(4, '0')}`,
    status: 'ENROLLED',
    user: {
      id: userOf(index),
      email: `s${index}@example.com`,
      profile: { firstName: 'Ada', lastName: `No${index}` },
    },
    cohort: null,
    track: null,
  }));
  const answers: Record<string, (args: Record<string, unknown>) => unknown> = {
    'student.findMany': (args) => {
      const ids = (args.where as { id?: { in: string[] } }).id?.in;
      return ids ? studentRows.filter((row) => ids.includes(row.id)) : studentRows;
    },
    'meetingAttendanceSetting.findUnique': () =>
      Object.keys(settings).length ? { values: settings } : null,
    // Everyone was absent from 4 sessions, and present at 0.
    'meetingParticipant.groupBy': () =>
      studentRows.map((row) => ({ userId: row.userId, attended: false, _count: { _all: 4 } })),
    'assessmentAssignment.groupBy': () => [],
    'application.findMany': () => [],
  };
  const tx = new Proxy(
    {},
    {
      get: (_target, model: string) =>
        new Proxy(
          {},
          {
            get: (_inner, method: string) => (args: Record<string, unknown>) => {
              const name = `${model}.${method}`;
              queries.push(name);
              const answer = answers[name];
              if (!answer) throw new Error(`Unexpected query: ${name}`);
              return Promise.resolve(answer(args));
            },
          },
        ),
    },
  );
  const txHost = { tx } as unknown as PrismaTxHost;
  const service = new AtRiskService(
    txHost,
    new MeetingAttendance(txHost, clock),
    new StudentSummaryService(txHost, {} as never),
    clock,
  );
  return { service, queries };
}

const page = (limit = 20): PageQueryDto => ({ page: 1, limit, skip: 0 });

describe('AtRiskService', () => {
  it('counts 500 students in five queries, however many there are', async () => {
    for (const size of [1, 500]) {
      const { service, queries } = fakeDatabase(size);
      expect(await service.count({})).toBe(size);
      expect(queries.sort()).toEqual([
        'assessmentAssignment.groupBy',
        'assessmentAssignment.groupBy',
        'meetingAttendanceSetting.findUnique',
        'meetingParticipant.groupBy',
        'student.findMany',
      ]);
    }
  });

  it('lists a page of them in six (a seventh only when a name must come from an application)', async () => {
    const { service, queries } = fakeDatabase(500);
    const result = await service.list({}, page(20));
    expect(result.students).toHaveLength(20);
    expect(result.counts).toEqual({ students: 500, atRisk: 500, measured: 500, notMeasured: 0 });
    // Everyone here has a profile name, so the application lookup for missing names is skipped.
    expect(queries).toHaveLength(6);
    expect(queries.filter((name) => name === 'student.findMany')).toHaveLength(2);
  });

  it('reads its three thresholds from the academy settings, with defaults', async () => {
    const defaults = await fakeDatabase(1).service.list({}, page());
    expect(defaults.thresholds).toEqual({
      attendancePercentage: 75,
      minMarkedSessions: 3,
      assessmentPassPercentage: 50,
    });
    const saved = await fakeDatabase(1, {
      course_min_attendance_percentage: 60,
      at_risk_min_marked_sessions: 5,
      at_risk_min_assessment_pass_percentage: 40,
    }).service.list({}, page());
    expect(saved.thresholds).toEqual({
      attendancePercentage: 60,
      minMarkedSessions: 5,
      assessmentPassPercentage: 40,
    });
    // Four marked sessions is fewer than five, so attendance flags nobody.
    expect(saved.students).toEqual([]);
    expect(saved.counts).toMatchObject({ atRisk: 0, measured: 1 });
  });
});

describe('belowCourseMinimum', () => {
  const rules = { courseMinimum: 75, minMarkedSessions: 3 };

  it('needs enough marked sessions before it says anything', () => {
    expect(belowCourseMinimum({ attended: 0, marked: 0 }, rules)).toBe(false);
    expect(belowCourseMinimum({ attended: 0, marked: 1 }, rules)).toBe(false);
    expect(belowCourseMinimum({ attended: 0, marked: 2 }, rules)).toBe(false);
    expect(belowCourseMinimum({ attended: 0, marked: 3 }, rules)).toBe(true);
    expect(belowCourseMinimum({ attended: 0, marked: 1 }, { ...rules, minMarkedSessions: 1 })).toBe(
      true,
    );
  });

  it('compares the rounded rate, and exactly the minimum is not below it', () => {
    expect(belowCourseMinimum({ attended: 3, marked: 4 }, rules)).toBe(false);
    expect(belowCourseMinimum({ attended: 2, marked: 3 }, rules)).toBe(true); // 67%
    // 74.6% rounds to 75%.
    expect(belowCourseMinimum({ attended: 97, marked: 130 }, rules)).toBe(false);
    expect(belowCourseMinimum({ attended: 1, marked: 3 }, { ...rules, courseMinimum: 0 })).toBe(
      false,
    );
  });
});
