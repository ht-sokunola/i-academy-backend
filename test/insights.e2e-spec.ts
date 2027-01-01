import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { v7 as newId } from 'uuid';
import { EMAIL_DISPATCH_QUEUE } from '../src/core/queue/queue.constants';
import {
  AssessmentAssignmentStatus,
  AssessmentDistributionStatus,
  AssessmentStatus,
  CohortStatus,
  Role,
  StudentStatus,
  TrackStatus,
} from '../src/generated/prisma/enums';
import {
  auth,
  createTestApp,
  createUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

const NOW = '2027-01-20T12:00:00+01:00';
/** The audit row is written after the response has gone out. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe('Insights: audit log for admins, at-risk students, system health', () => {
  let ctx: TestContext;
  let superAdmin: TestUser;
  let admin: TestUser;
  let tutor: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    ctx.clock.set(NOW);
    await resetState(ctx);
    superAdmin = await createUser(ctx, Role.SUPER_ADMIN);
    admin = await createUser(ctx, Role.ADMIN);
    tutor = await createUser(ctx, Role.TUTOR);
  });

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);

  // ── Audit log ──────────────────────────────────────────────────────────────

  describe('audit log', () => {
    const at = (minutes: number) => new Date(Date.parse('2027-01-10T10:00:00Z') + minutes * 60_000);
    const seed = async () => {
      // The sign-ins in `beforeEach` write their own rows a moment after they answer.
      await settle();
      await ctx.prisma.auditLog.deleteMany();
      const row = (
        minute: number,
        actor: { id: string; email: string } | null,
        role: Role | null,
        method: string,
        path: string,
        statusCode = 200,
      ) => ({
        userId: actor?.id ?? null,
        userEmail: actor?.email ?? null,
        userRole: role,
        method,
        path,
        statusCode,
        ipAddress: '203.0.113.9',
        userAgent: 'Mozilla/5.0 (test)',
        createdAt: at(minute),
      });
      await ctx.prisma.auditLog.createMany({
        data: [
          row(1, admin, Role.ADMIN, 'POST', '/api/v1/cohorts', 201),
          row(2, tutor, Role.TUTOR, 'PUT', '/api/v1/meetings/abc/attendance/x', 200),
          row(3, null, null, 'POST', '/api/v1/applications', 201),
          // Withheld from an admin, each for its own reason:
          row(4, superAdmin, Role.SUPER_ADMIN, 'DELETE', '/api/v1/cohorts/y', 500),
          row(5, admin, Role.ADMIN, 'PATCH', `/api/v1/users/${superAdmin.id}/status`, 403),
          row(6, admin, Role.ADMIN, 'PUT', '/api/v1/role-permissions', 403),
          row(7, admin, Role.ADMIN, 'PUT', '/api/v1/meetings/provider', 403),
          row(8, null, null, 'POST', '/api/v1/auth/login', 401),
          row(9, superAdmin, Role.SUPER_ADMIN, 'POST', '/api/v1/auth/login', 200),
          // A sign-in names its account, so an admin sees those of everyone but a super admin.
          row(10, tutor, Role.TUTOR, 'POST', '/api/v1/auth/login', 200),
        ],
      });
    };

    it('is for the super admin and admins, never for teachers or students', async () => {
      const student = await createUser(ctx, Role.STUDENT);
      for (const path of ['/api/v1/audit-logs', '/api/v1/audit-logs/export']) {
        await api().get(path).set(as(tutor)).expect(403);
        await api().get(path).set(as(student)).expect(403);
        await api().get(path).expect(401);
        await api().get(path).set(as(admin)).expect(200);
        await api().get(path).set(as(superAdmin)).expect(200);
      }
    });

    it('gives the super admin everything, with IP address and user agent', async () => {
      await seed();
      const all = await api().get('/api/v1/audit-logs').set(as(superAdmin)).expect(200);
      expect(all.body.pagination.total).toBe(10);
      expect(all.body.counts).toEqual({ total: 10, success: 5, clientErrors: 4, serverErrors: 1 });
      expect(all.body.data[0]).toMatchObject({
        path: '/api/v1/auth/login',
        ipAddress: '203.0.113.9',
        userAgent: 'Mozilla/5.0 (test)',
      });
    });

    it('withholds super admin, system and anonymous sign-in entries from an admin, and every IP address', async () => {
      await seed();
      const mine = await api().get('/api/v1/audit-logs').set(as(admin)).expect(200);
      expect(mine.body.data.map((log: { path: string }) => log.path)).toEqual([
        '/api/v1/auth/login',
        '/api/v1/applications',
        '/api/v1/meetings/abc/attendance/x',
        '/api/v1/cohorts',
      ]);
      // The one sign-in an admin sees is the tutor's: not the anonymous one, not the super admin's.
      expect(mine.body.data[0]).toMatchObject({ userId: tutor.id, userRole: 'TUTOR' });
      expect(mine.body.pagination.total).toBe(4);
      // The counts describe the admin's view, so they give nothing away either.
      expect(mine.body.counts).toEqual({ total: 4, success: 4, clientErrors: 0, serverErrors: 0 });
      for (const log of mine.body.data as Record<string, unknown>[]) {
        expect(Object.keys(log).sort()).toEqual(
          [
            'createdAt',
            'duration',
            'id',
            'method',
            'path',
            'statusCode',
            'userEmail',
            'userId',
            'userRole',
          ].sort(),
        );
      }
      const body = JSON.stringify(mine.body);
      expect(body).not.toContain('203.0.113.9');
      expect(body).not.toContain('Mozilla');
      expect(body).not.toContain(superAdmin.id);
      expect(body).not.toContain(superAdmin.email);

      // No filter reaches behind the view.
      const probes = [
        `?userId=${superAdmin.id}`,
        '?role=SUPER_ADMIN',
        `?actor=${encodeURIComponent(superAdmin.email)}`,
        '?path=role-permissions',
        '?search=auth&statusMin=400',
        `?search=${superAdmin.id}`,
        '?statusMin=400',
        '?method=delete',
      ];
      for (const probe of probes) {
        const res = await api().get(`/api/v1/audit-logs${probe}`).set(as(admin)).expect(200);
        expect(res.body.data).toEqual([]);
        const out = await api().get(`/api/v1/audit-logs/export${probe}`).set(as(admin)).expect(200);
        expect(out.body.data).toMatchObject({ logs: [], total: 0 });
      }
    });

    it('filters by actor, role, free text and date, a page at a time', async () => {
      await seed();
      const get = (query: string) => api().get(`/api/v1/audit-logs${query}`).set(as(superAdmin));
      const paths = (res: { body: { data: { path: string }[] } }) =>
        res.body.data.map((log) => log.path);

      expect(paths(await get(`?actor=${tutor.email.slice(0, 8).toUpperCase()}`))).toEqual([
        '/api/v1/auth/login',
        '/api/v1/meetings/abc/attendance/x',
      ]);
      expect((await get('?role=ADMIN')).body.pagination.total).toBe(4);
      expect(paths(await get('?path=/auth/&role=TUTOR'))).toEqual(['/api/v1/auth/login']);
      expect((await get('?search=COHORTS')).body.pagination.total).toBe(2);
      expect((await get(`?search=${admin.email}`)).body.pagination.total).toBe(4);
      expect(
        (await get(`?startDate=${at(2).toISOString()}&endDate=${at(3).toISOString()}`)).body
          .pagination.total,
      ).toBe(2);
      const second = await get('?limit=3&page=2').expect(200);
      expect(second.body.pagination).toEqual({ page: 2, limit: 3, total: 10, totalPages: 4 });
      expect(second.body.data).toHaveLength(3);
      await get('?role=WIZARD').expect(400);
    });

    it('exports the filtered log within the caller’s view and records each export', async () => {
      await seed();
      const full = await api()
        .get('/api/v1/audit-logs/export?limit=2&page=3')
        .set(as(superAdmin))
        .expect(200);
      // Paging is ignored: an export is every matching row up to the limit.
      expect(full.body.data).toMatchObject({ total: 10, limit: 5000, truncated: false });
      expect(full.body.data.logs).toHaveLength(10);
      expect(full.body.data.logs[0].ipAddress).toBe('203.0.113.9');

      const narrow = await api()
        .get('/api/v1/audit-logs/export?role=ADMIN&method=post')
        .set(as(admin))
        .expect(200);
      expect(narrow.body.data).toMatchObject({ total: 1, truncated: false });
      expect(narrow.body.data.logs[0].path).toBe('/api/v1/cohorts');
      expect(narrow.body.data.logs[0]).not.toHaveProperty('ipAddress');
      expect(narrow.body.data.logs[0]).not.toHaveProperty('userAgent');
      // A refused export hands nothing out, so it leaves no row.
      await api().get('/api/v1/audit-logs/export').set(as(tutor)).expect(403);
      await settle();

      const rows = await ctx.prisma.auditLog.findMany({
        where: { path: { contains: '/audit-logs/export' } },
        orderBy: { createdAt: 'asc' },
      });
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        userId: superAdmin.id,
        userRole: 'SUPER_ADMIN',
        method: 'GET',
        statusCode: 200,
        path: '/api/v1/audit-logs/export?rows=10&total=10&truncated=false',
      });
      expect(rows[1]).toMatchObject({
        userId: admin.id,
        userRole: 'ADMIN',
        path: '/api/v1/audit-logs/export?rows=1&total=1&truncated=false&role=ADMIN&method=POST',
      });
      // The admin sees their own export on the log, and not the super admin's.
      const seen = await api()
        .get('/api/v1/audit-logs?path=audit-logs/export')
        .set(as(admin))
        .expect(200);
      expect(seen.body.data.map((log: { userId: string }) => log.userId)).toEqual([admin.id]);
    });

    it('stops an export at the limit and says there were more', async () => {
      await settle();
      await ctx.prisma.auditLog.deleteMany();
      await ctx.prisma.auditLog.createMany({
        data: Array.from({ length: 5003 }, (_, index) => ({
          method: 'POST',
          path: `/api/v1/cohorts/${index}`,
          statusCode: 201,
          userId: admin.id,
          userRole: Role.ADMIN,
          createdAt: at(index),
        })),
      });
      const capped = await api().get('/api/v1/audit-logs/export').set(as(admin)).expect(200);
      expect(capped.body.data).toMatchObject({ total: 5003, limit: 5000, truncated: true });
      expect(capped.body.data.logs).toHaveLength(5000);
      await settle();
      expect(
        await ctx.prisma.auditLog.count({
          where: { path: '/api/v1/audit-logs/export?rows=5000&total=5003&truncated=true' },
        }),
      ).toBe(1);
    });
  });

  // ── At-risk students ───────────────────────────────────────────────────────

  describe('at-risk students', () => {
    let cyber: string;
    let cloud: string;
    let cohortId: string;
    let assessmentId: string;
    let meetings = 0;
    const students = new Map<string, TestUser>();

    const student = async (
      name: string,
      trackId: string,
      status: StudentStatus = StudentStatus.ENROLLED,
    ) => {
      const user = await createUser(ctx, Role.STUDENT, `${name}@example.com`);
      await ctx.prisma.student.update({
        where: { userId: user.id },
        data: { cohortId, trackId, status, studentNumber: `STU-${name}` },
      });
      students.set(name, user);
      return user;
    };
    /** A one-hour meeting on a day, with these people's marks (null: not marked yet). */
    const session = async (
      day: string,
      marks: [TestUser, boolean | null][],
      status = 'scheduled',
    ) => {
      meetings += 1;
      const start = new Date(`${day}T09:00:00.000Z`);
      await ctx.prisma.meeting.create({
        data: {
          id: newId(),
          title: `Class on ${day}`,
          meetingType: 'scheduled',
          status,
          startTime: start,
          endTime: new Date(start.getTime() + 3_600_000),
          timezone: 'Africa/Lagos',
          provider: 'zoom',
          providerMeetingId: `z-${meetings}`,
          joinUrl: 'https://zoom.example/j/1',
          cohortId,
          organizerId: tutor.id,
          organizerEmail: tutor.email,
          organizerName: 'Tutor',
          createdAt: start,
          updatedAt: start,
          participants: {
            create: [
              { email: tutor.email, userId: tutor.id, role: 'organizer', attended: true },
              ...marks.map(([user, attended]) => ({
                email: user.email,
                userId: user.id,
                role: 'attendee',
                attended,
              })),
            ],
          },
        },
      });
    };
    /** Marks someone present at `attended` of `marked` past sessions. */
    const attendance = async (user: TestUser, attended: number, marked: number) => {
      for (let index = 0; index < marked; index += 1) {
        await session(`2027-01-${String(index + 1).padStart(2, '0')}`, [[user, index < attended]]);
      }
    };
    const distribution = (
      overrides: Partial<{
        status: AssessmentDistributionStatus;
        availableUntil: Date | null;
        assessmentId: string;
      }> = {},
    ) =>
      ctx.prisma.assessmentDistribution.create({
        data: {
          id: newId(),
          assessmentId: overrides.assessmentId ?? assessmentId,
          title: 'Weekly test',
          cohortId,
          status: overrides.status ?? AssessmentDistributionStatus.ACTIVE,
          availableFrom: new Date('2027-01-05T08:00:00Z'),
          availableUntil:
            overrides.availableUntil === undefined
              ? new Date('2027-03-01T08:00:00Z')
              : overrides.availableUntil,
          passingScore: 70,
        },
      });
    /** One student's place in a new distribution, with this outcome. */
    const assigned = async (
      user: TestUser,
      outcome: 'passed' | 'failed' | 'missed' | 'open' | 'unswept',
      distributionOverrides: Parameters<typeof distribution>[0] = {},
    ) => {
      const over = outcome === 'missed' || outcome === 'unswept';
      const row = await distribution({
        ...(over ? { availableUntil: new Date('2027-01-15T08:00:00Z') } : {}),
        ...distributionOverrides,
      });
      await ctx.prisma.assessmentAssignment.create({
        data: {
          id: newId(),
          distributionId: row.id,
          assessmentId: row.assessmentId,
          userId: user.id,
          email: user.email,
          name: user.email,
          status:
            outcome === 'passed' || outcome === 'failed'
              ? AssessmentAssignmentStatus.COMPLETED
              : outcome === 'missed'
                ? AssessmentAssignmentStatus.EXPIRED
                : AssessmentAssignmentStatus.ASSIGNED,
          attemptsUsed: outcome === 'passed' || outcome === 'failed' ? 1 : 0,
          bestScore: outcome === 'passed' ? 90 : outcome === 'failed' ? 40 : null,
          latestScore: outcome === 'passed' ? 90 : outcome === 'failed' ? 40 : null,
          passed: outcome === 'passed' ? true : outcome === 'failed' ? false : null,
        },
      });
    };
    const assessment = (variant: string) =>
      ctx.prisma.assessment.create({
        data: {
          id: newId(),
          courseType: 'cybersecurity',
          difficulty: 'beginner',
          questionType: 'multiple_choice',
          variant,
          numQuestions: 4,
          estimatedDuration: 60,
          status: AssessmentStatus.READY,
          cohortId,
        },
      });
    const atRisk = (user: TestUser, query = '') =>
      api().get(`/api/v1/students/at-risk${query}`).set(as(user));
    const numbers = (res: { body: { data: { studentNumber: string }[] } }) =>
      res.body.data.map((row) => row.studentNumber);

    beforeEach(async () => {
      students.clear();
      const track = (name: string) =>
        ctx.prisma.track.create({
          data: { name, description: `${name} track`, status: TrackStatus.ACTIVE, syllabus: [] },
        });
      cyber = (await track('Cybersecurity')).id;
      cloud = (await track('Cloud')).id;
      cohortId = (
        await ctx.prisma.cohort.create({
          data: {
            name: 'Cohort 7',
            description: 'x',
            startDate: new Date('2027-01-01'),
            endDate: new Date('2027-09-01'),
            maxStudents: 30,
            status: CohortStatus.ACTIVE,
            tracks: { create: [{ trackId: cyber }, { trackId: cloud }] },
          },
        })
      ).id;
      // The tutor teaches Cybersecurity only.
      await ctx.prisma.tutor.create({
        data: { userId: tutor.id, tracks: { create: { trackId: cyber, role: 'Lead' } } },
      });
      assessmentId = (await assessment('track')).id;
    });

    it('is for staff only', async () => {
      const ada = await student('ada', cyber);
      await atRisk(ada).expect(403);
      await api().get('/api/v1/students/at-risk').expect(401);
      await atRisk(tutor).expect(200);
      await atRisk(admin).expect(200);
    });

    it('leaves out students with nothing recorded, and is empty when nobody is measured', async () => {
      const ada = await student('ada', cyber);
      await student('bola', cyber);
      // None of these is a record: a cancelled class, an unmarked place, a class still to come,
      // a draft assessment and one that is still open.
      await session('2027-01-05', [[ada, false]], 'cancelled');
      await session('2027-01-06', [[ada, null]]);
      await session('2027-02-06', [[ada, false]]);
      await assigned(ada, 'open', { status: AssessmentDistributionStatus.DRAFT });
      await assigned(ada, 'open');

      const res = await atRisk(admin).expect(200);
      expect(res.body.data).toEqual([]);
      expect(res.body.counts).toEqual({ students: 2, atRisk: 0, measured: 0, notMeasured: 2 });
      expect(res.body.thresholds).toEqual({
        attendancePercentage: 75,
        minMarkedSessions: 3,
        assessmentPassPercentage: 50,
      });
      const list = await api().get('/api/v1/students').set(as(admin)).expect(200);
      expect(list.body.atRisk).toBe(0);
    });

    it('flags attendance below the course minimum, not at it, with the figures', async () => {
      const ada = await student('ada', cyber);
      const bola = await student('bola', cyber);
      await attendance(ada, 3, 4); // exactly 75%
      await attendance(bola, 2, 4); // 50%
      // These change nothing for Ada: cancelled, unmarked and not yet ended.
      await session('2027-01-10', [[ada, false]], 'cancelled');
      await session('2027-01-11', [[ada, null]]);
      await session('2027-02-11', [[ada, false]]);

      const res = await atRisk(admin).expect(200);
      expect(numbers(res)).toEqual(['STU-bola']);
      expect(res.body.data[0]).toMatchObject({
        user: { email: 'bola@example.com', firstName: 'Kemi', lastName: 'Adebayo' },
        cohort: { id: cohortId, name: 'Cohort 7' },
        track: { id: cyber, name: 'Cybersecurity' },
        attendance: { attended: 2, marked: 4, rate: 50 },
        assessments: null,
        reasons: [
          {
            code: 'attendance_below_minimum',
            attended: 2,
            marked: 4,
            rate: 50,
            minimum: 75,
            minimumMarked: 3,
          },
        ],
      });
      expect(res.body.counts).toEqual({ students: 2, atRisk: 1, measured: 2, notMeasured: 0 });

      // The minimum is the academy's setting: raise it and Ada falls below it too.
      await api()
        .put('/api/v1/meetings/attendance-settings')
        .set(as(superAdmin))
        .send({ course_min_attendance_percentage: 80 })
        .expect(200);
      const raised = await atRisk(admin).expect(200);
      expect(numbers(raised)).toEqual(['STU-bola', 'STU-ada']);
      expect(raised.body.data[1].reasons).toEqual([
        {
          code: 'attendance_below_minimum',
          attended: 3,
          marked: 4,
          rate: 75,
          minimum: 80,
          minimumMarked: 3,
        },
      ]);
      expect(raised.body.thresholds.attendancePercentage).toBe(80);
    });

    it('does not let attendance flag anyone before enough sessions are marked', async () => {
      const ada = await student('ada', cyber);
      const bola = await student('bola', cyber);
      const rules = (body: Record<string, unknown>, user = superAdmin) =>
        api().put('/api/v1/meetings/attendance-settings').set(as(user)).send(body);
      // One absence out of one session is 0%, and no reason to worry anyone yet.
      await attendance(ada, 0, 1);
      await attendance(bola, 0, 2);
      const early = await atRisk(admin).expect(200);
      expect(early.body.data).toEqual([]);
      // They are measured (the figures exist); attendance just cannot flag them yet.
      expect(early.body.counts).toEqual({ students: 2, atRisk: 0, measured: 2, notMeasured: 0 });
      expect(early.body.thresholds.minMarkedSessions).toBe(3);
      expect((await api().get('/api/v1/students').set(as(admin)).expect(200)).body.atRisk).toBe(0);

      // Bola's third marked session reaches the minimum; Ada still has one.
      await attendance(bola, 1, 1);
      const third = await atRisk(admin).expect(200);
      expect(numbers(third)).toEqual(['STU-bola']);
      expect(third.body.data[0].reasons).toEqual([
        {
          code: 'attendance_below_minimum',
          attended: 1,
          marked: 3,
          rate: 33,
          minimum: 75,
          minimumMarked: 3,
        },
      ]);

      // The minimum is the academy's setting, for the super admin, within bounds.
      await rules({ at_risk_min_marked_sessions: 1 }, admin).expect(403);
      await rules({ at_risk_min_marked_sessions: 0 }).expect(400);
      await rules({ at_risk_min_marked_sessions: 101 }).expect(400);
      await rules({ at_risk_min_marked_sessions: 1.5 }).expect(400);
      const saved = await rules({ at_risk_min_marked_sessions: 1 }).expect(200);
      expect(saved.body.data).toMatchObject({
        at_risk_min_marked_sessions: 1,
        at_risk_min_assessment_pass_percentage: 50,
        course_min_attendance_percentage: 75,
      });
      const lowered = await atRisk(admin).expect(200);
      expect(numbers(lowered)).toEqual(['STU-ada', 'STU-bola']);
      expect(lowered.body.thresholds.minMarkedSessions).toBe(1);
      await rules({ at_risk_min_marked_sessions: 4 }).expect(200);
      expect((await atRisk(admin).expect(200)).body.data).toEqual([]);
    });

    it('takes the assessment pass minimum from the same settings', async () => {
      const ada = await student('ada', cyber);
      // 1 passed of 2 concluded: exactly half.
      await assigned(ada, 'passed');
      await assigned(ada, 'failed');
      expect((await atRisk(admin).expect(200)).body.data).toEqual([]);

      const rules = (body: Record<string, unknown>) =>
        api().put('/api/v1/meetings/attendance-settings').set(as(superAdmin)).send(body);
      await rules({ at_risk_min_assessment_pass_percentage: 101 }).expect(400);
      await rules({ at_risk_min_assessment_pass_percentage: -1 }).expect(400);
      await rules({ at_risk_min_assessment_pass_percentage: 60 }).expect(200);
      const raised = await atRisk(admin).expect(200);
      expect(numbers(raised)).toEqual(['STU-ada']);
      expect(raised.body.data[0].reasons).toEqual([
        { code: 'assessments_failed', count: 1, concluded: 2, passRate: 50, minimum: 60 },
      ]);
      expect(raised.body.thresholds).toEqual({
        attendancePercentage: 75,
        minMarkedSessions: 3,
        assessmentPassPercentage: 60,
      });
      // 0 switches the assessment check off.
      await rules({ at_risk_min_assessment_pass_percentage: 0 }).expect(200);
      expect((await atRisk(admin).expect(200)).body.data).toEqual([]);
    });

    it('flags students who passed fewer than half of their concluded assessments', async () => {
      const ada = await student('ada', cyber);
      const bola = await student('bola', cyber);
      const chidi = await student('chidi', cyber);
      const dayo = await student('dayo', cyber);
      // Ada: 1 passed of 2 concluded, exactly half, so not below it.
      await assigned(ada, 'passed');
      await assigned(ada, 'failed');
      await assigned(ada, 'open');
      // Bola: 1 passed, 1 failed, 1 missed: a third.
      await assigned(bola, 'passed');
      await assigned(bola, 'failed');
      await assigned(bola, 'missed');
      // Chidi: missed one the worker has not swept yet, and one in a closed distribution.
      await assigned(chidi, 'unswept');
      await assigned(chidi, 'unswept', {
        status: AssessmentDistributionStatus.CLOSED,
        availableUntil: null,
      });
      // Dayo failed an entry test as an applicant; that is not a student assessment.
      await assigned(dayo, 'failed', { assessmentId: (await assessment('application')).id });

      const res = await atRisk(admin).expect(200);
      expect(numbers(res)).toEqual(['STU-bola', 'STU-chidi']);
      expect(res.body.data[0]).toMatchObject({
        attendance: null,
        assessments: { passed: 1, failed: 1, missed: 1, concluded: 3, passRate: 33 },
        reasons: [
          { code: 'assessments_failed', count: 1, concluded: 3, passRate: 33, minimum: 50 },
          { code: 'assessments_missed', count: 1, concluded: 3, passRate: 33, minimum: 50 },
        ],
      });
      expect(res.body.data[1].reasons).toEqual([
        { code: 'assessments_missed', count: 2, concluded: 2, passRate: 0, minimum: 50 },
      ]);
      // Ada is measured and fine; Dayo has nothing recorded as a student.
      expect(res.body.counts).toEqual({ students: 4, atRisk: 2, measured: 3, notMeasured: 1 });
    });

    it('lists the most pressing first, pages, searches, and counts enrolled students only', async () => {
      const ada = await student('ada', cyber);
      const bola = await student('bola', cyber);
      const chidi = await student('chidi', cloud);
      const gone = await student('gone', cyber, StudentStatus.WITHDRAWN);
      await attendance(ada, 2, 4); // 50%
      await attendance(bola, 0, 3); // 0%, and a failed assessment: two reasons
      await assigned(bola, 'failed');
      await attendance(chidi, 0, 3);
      await attendance(gone, 0, 3);

      const all = await atRisk(admin).expect(200);
      expect(numbers(all)).toEqual(['STU-bola', 'STU-chidi', 'STU-ada']);
      expect(all.body.pagination).toEqual({ page: 1, limit: 20, total: 3, totalPages: 1 });

      const second = await atRisk(admin, '?limit=2&page=2').expect(200);
      expect(numbers(second)).toEqual(['STU-ada']);
      expect(second.body.pagination).toEqual({ page: 2, limit: 2, total: 3, totalPages: 2 });

      expect(numbers(await atRisk(admin, '?search=chidi'))).toEqual(['STU-chidi']);
      expect(numbers(await atRisk(admin, `?trackId=${cloud}`))).toEqual(['STU-chidi']);
      expect(numbers(await atRisk(admin, `?cohortId=${cohortId}&trackId=${cyber}`))).toEqual([
        'STU-bola',
        'STU-ada',
      ]);
      await atRisk(admin, '?status=ENROLLED').expect(400);
      await atRisk(admin, '?search=a').expect(400);
    });

    it('shows a tutor their own tracks only, on the list, the count and the dashboard', async () => {
      const ada = await student('ada', cyber);
      const chidi = await student('chidi', cloud);
      await attendance(ada, 0, 3);
      await attendance(chidi, 0, 3);

      const theirs = await atRisk(tutor).expect(200);
      expect(numbers(theirs)).toEqual(['STU-ada']);
      expect(theirs.body.counts).toEqual({ students: 1, atRisk: 1, measured: 1, notMeasured: 0 });
      // Asking for another track by name does not widen the scope.
      expect((await atRisk(tutor, `?trackId=${cloud}`).expect(200)).body.data).toEqual([]);
      expect(JSON.stringify(theirs.body)).not.toContain('chidi');

      const tutorList = await api().get('/api/v1/students').set(as(tutor)).expect(200);
      expect(tutorList.body.atRisk).toBe(1);
      const adminList = await api().get('/api/v1/students').set(as(admin)).expect(200);
      expect(adminList.body.atRisk).toBe(2);
      // The count ignores the list's status filter and search, like the status counts do.
      const narrowed = await api()
        .get('/api/v1/students?status=GRADUATED&search=nobody')
        .set(as(admin))
        .expect(200);
      expect(narrowed.body.atRisk).toBe(2);

      const trainer = await api().get('/api/v1/dashboard/trainer').set(as(tutor)).expect(200);
      expect(trainer.body.data.metrics.atRiskStudents).toBe(1);
      const board = await api().get('/api/v1/dashboard').set(as(admin)).expect(200);
      expect(board.body.data.phase).toBe('cohort');
      expect(board.body.data.metrics.atRiskStudents).toBe(2);

      // A teacher with no tracks has no students, so nobody at risk.
      const idle = await createUser(ctx, Role.TRAINER);
      const none = await atRisk(idle).expect(200);
      expect(none.body.data).toEqual([]);
      expect(none.body.counts.students).toBe(0);
    });

    it('stores nothing', async () => {
      const ada = await student('ada', cyber);
      await attendance(ada, 0, 2);
      const before = await ctx.prisma.student.findUniqueOrThrow({ where: { userId: ada.id } });
      await settle();
      await ctx.prisma.auditLog.deleteMany();
      await atRisk(admin).expect(200);
      await settle();
      expect(await ctx.prisma.student.findUniqueOrThrow({ where: { userId: ada.id } })).toEqual(
        before,
      );
      expect(await ctx.prisma.auditLog.count()).toBe(0);
    });
  });

  // ── System health ──────────────────────────────────────────────────────────

  describe('system health', () => {
    const detail = (user: TestUser) => api().get('/api/v1/system/health/detail').set(as(user));

    it('is for the super admin only, and the public liveness route stays public', async () => {
      const student = await createUser(ctx, Role.STUDENT);
      await detail(admin).expect(403);
      await detail(tutor).expect(403);
      await detail(student).expect(403);
      await api().get('/api/v1/system/health/detail').expect(401);
      await detail(superAdmin).expect(200);
      const live = await api().get('/health/live').expect(200);
      expect(live.body).toEqual({ status: 'ok' });
    });

    it('reports the database, Redis, queues and the services in use, by name', async () => {
      const res = await detail(superAdmin).expect(200);
      const data = res.body.data;
      expect(Object.keys(data).sort()).toEqual(
        [
          'ai',
          'app',
          'checkedAt',
          'database',
          'email',
          'failedJobs',
          'meetings',
          'migrations',
          'queues',
          'redis',
          'status',
          'storage',
          'worker',
        ].sort(),
      );
      expect(data.database).toEqual({ reachable: true, latencyMs: expect.any(Number) });
      expect(data.redis).toEqual({ reachable: true, latencyMs: expect.any(Number) });
      expect(data.app).toEqual({
        version: expect.stringMatching(/^\d+\.\d+\.\d+/),
        environment: 'test',
        uptimeSeconds: expect.any(Number),
        startedAt: expect.any(String),
        nodeVersion: process.version,
      });
      // The test run applies every migration before it starts.
      expect(data.migrations).toEqual({ applied: expect.any(Number), failed: 0, pending: 0 });
      expect(data.migrations.applied).toBeGreaterThan(0);
      expect(data.email).toEqual({ transport: 'memory' });
      expect(data.storage).toEqual({ driver: 'memory' });
      expect(data.ai).toEqual({ provider: 'fake', configured: true });
      expect(data.meetings).toEqual({ provider: 'none' });
      expect(data.queues.map((queue: { name: string }) => queue.name)).toEqual([
        'email-dispatch',
        'maintenance',
        'assessments',
        'cohorts',
        'applications',
        'documents',
        'notices',
      ]);
      for (const queue of data.queues as Record<string, unknown>[]) {
        expect(Object.keys(queue).sort()).toEqual(
          [
            'active',
            'delayed',
            'failed',
            'name',
            'oldestWaitingAgeSeconds',
            'reachable',
            'waiting',
            'workers',
          ].sort(),
        );
        expect(queue).toMatchObject({ reachable: true, active: 0, failed: 0 });
      }
      // Redis lists a server's clients whatever database they use, so a worker running beside
      // the tests on the same Redis counts as connected here. Either answer is a boolean.
      expect(data.worker).toEqual({ connected: expect.any(Boolean) });
      expect(['ok', 'degraded']).toContain(data.status);
    });

    it('counts waiting jobs with the age of the oldest, and names the meeting provider', async () => {
      const queue = ctx.app.get<Queue>(getQueueToken(EMAIL_DISPATCH_QUEUE));
      await queue.add('probe', { n: 1 }, { timestamp: Date.now() - 120_000 });
      await queue.add('probe', { n: 2 });
      await queue.add('probe', { n: 3 }, { delay: 60_000 });
      await ctx.prisma.meetingProviderSetting.create({
        data: { id: 1, provider: 'zoom', zoom: 'sealed-credentials', updatedAt: new Date() },
      });

      const res = await detail(superAdmin).expect(200);
      const email = (res.body.data.queues as { name: string }[]).find(
        (entry) => entry.name === 'email-dispatch',
      );
      expect(email).toMatchObject({ waiting: 2, delayed: 1, active: 0, failed: 0 });
      const age = (email as unknown as { oldestWaitingAgeSeconds: number }).oldestWaitingAgeSeconds;
      expect(age).toBeGreaterThanOrEqual(120);
      expect(age).toBeLessThan(180);
      expect(res.body.data.meetings).toEqual({ provider: 'zoom' });
      expect(JSON.stringify(res.body)).not.toContain('sealed-credentials');
      await queue.obliterate({ force: true });
    });

    it('leaks no secret, key, connection string or host', async () => {
      const res = await detail(superAdmin).expect(200);
      const body = JSON.stringify(res.body);
      const secrets = [
        process.env.DATABASE_URL,
        process.env.REDIS_URL,
        process.env.JWT_PRIVATE_KEY,
        process.env.JWT_PUBLIC_KEY,
        process.env.APP_ENCRYPTION_KEY,
        process.env.HASH_PEPPER,
      ];
      for (const secret of secrets) {
        expect(secret).toBeTruthy();
        expect(body).not.toContain(secret);
      }
      expect(body).not.toMatch(
        /postgres(ql)?:\/\/|rediss?:\/\/|smtps?:\/\/|localhost|127\.0\.0\.1/i,
      );
      expect(body).not.toMatch(/BEGIN [A-Z ]*KEY/);
      // No key anywhere in the response is named like something that holds a secret.
      const keys: string[] = [];
      const walk = (value: unknown) => {
        if (Array.isArray(value)) return value.forEach(walk);
        if (value && typeof value === 'object') {
          for (const [key, inner] of Object.entries(value)) {
            keys.push(key);
            walk(inner);
          }
        }
      };
      walk(res.body);
      for (const key of keys) {
        expect(key).not.toMatch(/key|secret|password|token|url|host|credential|bucket|dsn/i);
      }
    });
  });
});
