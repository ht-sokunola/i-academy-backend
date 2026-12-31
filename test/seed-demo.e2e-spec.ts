import request from 'supertest';
import { ALL_DEMO_EMAILS, demoEmail, demoId, STUDENTS } from '../scripts/seed-demo/data';
import {
  assertMayRun,
  assertUsablePassword,
  describeTarget,
  generatePassword,
  SeedRefusedError,
} from '../scripts/seed-demo/guard';
import { DemoRemovalBlockedError, removeDemo } from '../scripts/seed-demo/remove';
import { seedDemo } from '../scripts/seed-demo/seed';
import {
  ApplicationStatus,
  CohortStatus,
  Role,
  StudentStatus,
  TrackStatus,
} from '../src/generated/prisma/enums';
import { PasswordHasher } from '../src/modules/identity/password-hasher.service';
import {
  auth,
  createTestApp,
  insertUser,
  login,
  resetState,
  TestContext,
} from './helpers/test-app';

// Wednesday 20 January 2027, noon in Lagos.
const NOW = '2027-01-20T12:00:00+01:00';
const DEMO_PASSWORD = generatePassword();

describe('seed-demo', () => {
  let ctx: TestContext;
  let hashed = 0;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    await resetState(ctx);
    hashed = 0;
  });

  const api = () => request(ctx.http);
  const seed = () =>
    seedDemo(ctx.prisma, {
      now: ctx.clock.now(),
      passwordHash: () => {
        hashed += 1;
        return new PasswordHasher().hash(DEMO_PASSWORD);
      },
    });

  /** Rows in every table. Sign-in sessions and the audit trail are left out: using the API
   *  writes them, and the seed never does. */
  const counts = async (): Promise<Record<string, number>> => {
    const tables = await ctx.prisma.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename NOT IN ('_prisma_migrations', 'auth_sessions', 'audit_logs')
      ORDER BY tablename`;
    const result: Record<string, number> = {};
    for (const { tablename } of tables) {
      const rows = await ctx.prisma.$queryRawUnsafe<{ count: number }[]>(
        `SELECT COUNT(*)::int AS count FROM "${tablename}"`,
      );
      result[tablename] = rows[0].count;
    }
    return result;
  };

  /** Data that is not the seed's, which must come through a seed and a removal untouched. */
  const realData = async () => {
    const superAdmin = await insertUser(ctx, Role.SUPER_ADMIN, { email: 'owner@example.com' });
    const track = await ctx.prisma.track.create({
      data: {
        name: 'Cyber Security',
        description: 'Real',
        syllabus: [],
        status: TrackStatus.ACTIVE,
      },
    });
    const cohort = await ctx.prisma.cohort.create({
      data: {
        name: 'Real cohort',
        description: 'Real',
        startDate: new Date('2027-01-04'),
        endDate: new Date('2027-06-30'),
        maxStudents: 20,
        status: CohortStatus.ACTIVE,
        tracks: { create: [{ trackId: track.id }] },
      },
    });
    const student = await insertUser(ctx, Role.STUDENT, { email: 'real.student@example.com' });
    await ctx.prisma.student.update({
      where: { userId: student.id },
      data: { studentNumber: 'HTA/2027/000007', cohortId: cohort.id, trackId: track.id },
    });
    return { superAdmin, track, cohort, student };
  };

  const signIn = async (email: string): Promise<string> => {
    const res = await login(ctx, email, DEMO_PASSWORD);
    expect(res.status).toBe(200);
    return (res.body as { data: { token: string } }).data.token;
  };

  describe('guards', () => {
    const url = 'postgresql://someone:hunter2@db.internal:6543/i_academy_dev?schema=public';

    it('refuses production, and anything not asked for outright', () => {
      expect(() =>
        assertMayRun({ NODE_ENV: 'production', SEED_DEMO: 'true', DATABASE_URL: url }),
      ).toThrow(/NODE_ENV is "production"/);
      expect(() => assertMayRun({ NODE_ENV: 'development', DATABASE_URL: url })).toThrow(
        /SEED_DEMO=true/,
      );
      expect(() =>
        assertMayRun({ NODE_ENV: 'development', SEED_DEMO: 'yes', DATABASE_URL: url }),
      ).toThrow(SeedRefusedError);
      expect(() => assertMayRun({ NODE_ENV: 'development', SEED_DEMO: 'true' })).toThrow(
        /DATABASE_URL/,
      );
    });

    it('names the host and database it will write to, never the credentials', () => {
      const target = assertMayRun({
        NODE_ENV: 'development',
        SEED_DEMO: 'true',
        DATABASE_URL: url,
      });
      expect(target).toEqual({ host: 'db.internal', port: '6543', database: 'i_academy_dev' });
      expect(JSON.stringify(describeTarget(url))).not.toMatch(/hunter2|someone/);
    });

    it('holds demo passwords to the portal rule', () => {
      expect(() => assertUsablePassword('short')).toThrow(SeedRefusedError);
      expect(() => assertUsablePassword('alllowercase1234')).toThrow(SeedRefusedError);
      for (let i = 0; i < 20; i++)
        expect(() => assertUsablePassword(generatePassword())).not.toThrow();
    });
  });

  it('creates the demo data once: a second run changes nothing', async () => {
    await realData();
    const before = await counts();

    const first = await seed();
    const afterFirst = await counts();
    expect(first.accountsCreated).toBe(ALL_DEMO_EMAILS.length - 1);
    expect(first.superAdmin).toBe('left-alone');
    expect(afterFirst.users).toBe(before.users + ALL_DEMO_EMAILS.length - 1);
    expect(afterFirst.students).toBe(before.students + 24);
    expect(afterFirst.cohorts).toBe(before.cohorts + 2);
    expect(afterFirst.tracks).toBe(before.tracks + 3);
    expect(afterFirst.applications).toBe(20);
    expect(afterFirst.meetings).toBe(13);

    const snapshot = async () => ({
      users: await ctx.prisma.user.findMany({ orderBy: { id: 'asc' } }),
      students: await ctx.prisma.student.findMany({ orderBy: { id: 'asc' } }),
      meetings: await ctx.prisma.meeting.findMany({ orderBy: { id: 'asc' } }),
      marks: await ctx.prisma.meetingParticipant.findMany({
        orderBy: [{ meetingId: 'asc' }, { email: 'asc' }],
      }),
    });
    const rowsFirst = await snapshot();

    // A later run, on another day: nothing is added and no date or password moves.
    ctx.clock.advance(3 * 86_400_000);
    const second = await seed();
    expect(await counts()).toEqual(afterFirst);
    expect(Object.values(second.created).every((count) => count === 0)).toBe(true);
    expect(second.found).toEqual(first.created);
    expect(second.accountsCreated).toBe(0);
    expect(await snapshot()).toEqual(rowsFirst);
    // The password is only asked for when an account has to be made.
    expect(hashed).toBe(1);
  });

  it('makes a demo super admin only when there is none, and finds it again', async () => {
    const first = await seed();
    expect(first.superAdmin).toBe('created');
    expect(first.accountsCreated).toBe(ALL_DEMO_EMAILS.length);
    const second = await seed();
    expect(second.superAdmin).toBe('found');
    expect(await ctx.prisma.user.count({ where: { role: Role.SUPER_ADMIN } })).toBe(1);
    const token = await signIn(demoEmail('superadmin'));
    const me = await api().get('/api/v1/auth/me').set(auth(token));
    expect(me.status).toBe(200);
  });

  it('gives every status, real student numbers and linked applications', async () => {
    await realData();
    await seed();
    const students = await ctx.prisma.student.findMany({
      where: { user: { email: { in: STUDENTS.map((student) => student.email) } } },
      include: { application: true, user: { include: { profile: true } } },
    });
    expect(students).toHaveLength(24);
    const byStatus = (status: StudentStatus) => students.filter((s) => s.status === status).length;
    expect(byStatus(StudentStatus.ENROLLED)).toBe(12);
    expect(byStatus(StudentStatus.ONBOARDING)).toBe(2);
    expect(byStatus(StudentStatus.ONBOARDING_SUBMITTED)).toBe(1);
    expect(byStatus(StudentStatus.ONBOARDING_ACCEPTED)).toBe(2);
    expect(byStatus(StudentStatus.GRADUATED)).toBe(5);
    expect(byStatus(StudentStatus.WITHDRAWN)).toBe(2);
    for (const student of students) {
      expect(student.studentNumber).toMatch(/^HTA\/20\d\d\/\d{6}$/);
      expect(student.user.profile).toMatchObject({
        firstName: expect.any(String),
        phone: expect.stringMatching(/^\+234/),
        gender: expect.stringMatching(/^(Female|Male)$/),
        state: expect.any(String),
      });
    }
    // The numbers carry on from the one a real student already holds, and none is reused.
    const numbers = students.map((s) => s.studentNumber);
    expect(new Set(numbers).size).toBe(24);
    expect(numbers).not.toContain('HTA/2027/000007');
    expect(numbers).toContain('HTA/2027/000008');

    const linked = students.filter((s) => s.applicationId);
    expect(linked).toHaveLength(10);
    for (const student of linked) {
      expect(student.application).toMatchObject({
        status: ApplicationStatus.ADMISSION_ACCEPTED,
        applicantEmail: student.user.email,
        metadata: expect.objectContaining({ studentId: student.id, userId: student.userId }),
      });
    }
    const early = await ctx.prisma.application.groupBy({
      by: ['status'],
      where: { student: null },
      _count: { _all: true },
    });
    expect(Object.fromEntries(early.map((row) => [row.status, row._count._all]))).toEqual({
      PENDING: 2,
      REVIEWING: 2,
      ASSESSMENT_SCHEDULED: 2,
      ASSESSMENT_SUBMITTED: 2,
      ADMISSION_OFFERED: 1,
      REJECTED: 1,
    });
  });

  it('lets the seeded admin, tutor and student sign in and see the seeded rows', async () => {
    await realData();
    await seed();
    const admin = await signIn(demoEmail('admin'));
    const tutor = await signIn(demoEmail('tutor'));
    const trainer = await signIn(demoEmail('trainer'));
    const student = await signIn(demoEmail('student'));
    const current = demoId('cohort:current');

    // An applicant has an account but has not been admitted.
    expect((await login(ctx, demoEmail('applicant01'), DEMO_PASSWORD)).status).not.toBe(200);
    expect((await login(ctx, demoEmail('admin'), 'Wrong-password-1!')).status).toBe(401);

    // Students list: the count per status, and averages from the course records.
    const list = await api()
      .get('/api/v1/students')
      .query({ cohortId: current, limit: 50 })
      .set(auth(admin));
    expect(list.status).toBe(200);
    expect(list.body.pagination.total).toBe(18);
    expect(list.body.stats).toEqual({
      ENROLLED: 12,
      ONBOARDING: 2,
      ONBOARDING_SUBMITTED: 1,
      ONBOARDING_ACCEPTED: 2,
      WITHDRAWN: 1,
    });
    expect(list.body.averages.attendanceRecords).toBeGreaterThan(50);
    expect(list.body.averages.attendanceRate).toBeGreaterThan(60);
    expect(list.body.averages.scoreRecords).toBeGreaterThan(20);
    // A tutor sees only the track they teach.
    const taught = await api().get('/api/v1/students').query({ limit: 50 }).set(auth(tutor));
    expect(taught.status).toBe(200);
    expect(taught.body.pagination.total).toBe(10);

    // Attendance: one session today, one finished session not fully marked, two people low.
    const overview = await api()
      .get('/api/v1/meetings/attendance/overview')
      .query({ cohort_id: current, limit: 50 })
      .set(auth(admin));
    expect(overview.status).toBe(200);
    expect(overview.body.pagination.total).toBe(13);
    expect(overview.body.stats).toMatchObject({
      sessions_today: 1,
      sessions_needing_entry: 1,
      below_threshold_count: 2,
    });
    expect(overview.body.stats.overall_attendance_rate).toBeGreaterThan(60);
    expect(overview.body.stats.overall_attendance_rate).toBeLessThan(95);
    const low = (overview.body.at_risk.students as { email: string }[]).map((row) => row.email);
    expect(low.sort()).toEqual([demoEmail('student05'), demoEmail('student09')]);
    const states = (overview.body.data as { state: string }[]).map((row) => row.state);
    expect(states.filter((state) => state === 'recorded')).toHaveLength(8);
    expect(states.filter((state) => state === 'needs_entry')).toHaveLength(1);
    expect(states.filter((state) => state === 'in_progress')).toHaveLength(1);
    expect(states.filter((state) => state === 'scheduled')).toHaveLength(3);
    // The tutor runs their own sessions and can open the unmarked one.
    const mine = await api()
      .get('/api/v1/meetings/attendance/overview')
      .query({ state: 'needs_entry' })
      .set(auth(tutor));
    expect(mine.status).toBe(200);
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0]).toMatchObject({ can_manage: true, unmarked_count: 3 });
    const register = await api()
      .get(`/api/v1/meetings/${mine.body.data[0].id}/attendance`)
      .set(auth(tutor));
    expect(register.status).toBe(200);
    expect(register.body.data.total_participant_count).toBe(6);

    // Reports: charts have data for admins and for a trainer's own tracks.
    for (const token of [admin, trainer]) {
      const reports = await api()
        .get('/api/v1/reports')
        .query({ cohortId: current })
        .set(auth(token));
      expect(reports.status).toBe(200);
      const data = reports.body.data;
      expect(data.metrics.enrolledStudents).toBeGreaterThan(0);
      expect(data.metrics.attendanceRecords).toBeGreaterThan(20);
      expect(data.metrics.gradedRecords).toBeGreaterThan(10);
      expect(data.metrics.avgGrade).toBeGreaterThan(40);
      expect(data.metrics.overallAttendanceRate).toBeGreaterThan(50);
      expect(data.attendanceTrend.length).toBeGreaterThan(2);
      expect(data.assessmentPerformance.length).toBeGreaterThan(0);
      expect(data.gradeDistribution.some((row: { count: number }) => row.count > 0)).toBe(true);
      expect(data.cohortProgress.map((row: { cohort: string }) => row.cohort)).toContain(
        'Seeded Demo Cohort (current)',
      );
    }
    const funnel = (
      await api().get('/api/v1/reports').query({ cohortId: current }).set(auth(admin))
    ).body.data.applicationFunnel as { stage: string; value: number }[];
    // The first stage counts every application to the cohort.
    expect(funnel[0].value).toBe(20);

    // The student: their meetings, their inbox, and a test they have not sat yet.
    const meetings = await api().get('/api/v1/meetings/me').set(auth(student));
    expect(meetings.status).toBe(200);
    const inbox = await api().get('/api/v1/notifications/me').set(auth(student));
    expect(inbox.status).toBe(200);
    expect(JSON.stringify(inbox.body)).toContain('Welcome to the programme');
    const unread = await api().get('/api/v1/notifications/me/unread-count').set(auth(student));
    expect(JSON.stringify(unread.body)).toContain('"unread":3');
    const me = await api().get('/api/v1/auth/me').set(auth(student));
    expect(me.body.data).toMatchObject({ role: 'STUDENT', roleStatus: 'ENROLLED' });
  });

  it('stores attempts the way the API would have marked them', async () => {
    await seed();
    const scores = await ctx.prisma.assessmentScore.findMany({
      orderBy: { scorePercentage: 'desc' },
    });
    expect(scores).toHaveLength(7);
    for (const score of scores) {
      expect(score.correctAnswers + score.incorrectAnswers).toBe(score.totalQuestions);
      expect(score.passed).toBe(score.scorePercentage >= score.passingScore);
    }
    const track = await ctx.prisma.assessmentAssignment.groupBy({
      by: ['status', 'passed'],
      where: { distributionId: demoId('distribution:track') },
      _count: { _all: true },
    });
    const tallies = track.map((row) => `${row.status}:${String(row.passed)}:${row._count._all}`);
    expect(tallies.sort()).toEqual(
      ['ASSIGNED:null:3', 'COMPLETED:false:1', 'COMPLETED:true:3', 'IN_PROGRESS:null:1'].sort(),
    );
    // An entry test is open for every track of the active cohort, so the worker's repair pass
    // has nothing to generate.
    const entry = await ctx.prisma.assessmentDistribution.findUniqueOrThrow({
      where: { id: demoId('distribution:entry') },
      include: { assessment: true },
    });
    expect(entry).toMatchObject({ status: 'ACTIVE', trackId: null });
    expect(entry.assessment.variant).toBe('application');
    expect(entry.availableUntil!.getTime()).toBeGreaterThan(
      ctx.clock.now().getTime() + 300 * 86_400_000,
    );
    // Nothing was queued for sending.
    expect(await ctx.prisma.emailOutbox.count()).toBe(0);
  });

  it('removes exactly the demo data, including what demo accounts made since', async () => {
    const real = await realData();
    const before = await counts();
    await seed();

    // Used as a demo would be: sign in, and have the demo tutor mark someone present.
    const tutor = await signIn(demoEmail('tutor'));
    await signIn(demoEmail('student'));
    const meeting = demoId('meeting:se-week-4');
    const marked = await api()
      .put(`/api/v1/meetings/${meeting}/attendance/${demoEmail('student06')}`)
      .query({ attended: true })
      .set(auth(tutor));
    expect(marked.status).toBe(200);
    await ctx.prisma.resource.create({
      data: {
        title: 'Added during the demo',
        type: 'LINK',
        url: 'https://example.com/extra',
        trackId: demoId('track:se'),
        createdById: (
          await ctx.prisma.user.findUniqueOrThrow({ where: { email: demoEmail('tutor') } })
        ).id,
      },
    });

    const result = await removeDemo(ctx.prisma);
    expect(result.removed.users).toBe(ALL_DEMO_EMAILS.length - 1);
    expect(result.removed.resources).toBe(11);
    expect(await counts()).toEqual(before);
    expect(
      await ctx.prisma.authSession.count({ where: { user: { email: { startsWith: 'demo.' } } } }),
    ).toBe(0);
    // The real rows are the same rows.
    expect(await ctx.prisma.user.findUnique({ where: { id: real.superAdmin.id } })).not.toBeNull();
    expect(
      await ctx.prisma.student.findUnique({ where: { userId: real.student.id } }),
    ).toMatchObject({
      studentNumber: 'HTA/2027/000007',
      cohortId: real.cohort.id,
    });
    expect(await ctx.prisma.track.findUnique({ where: { id: real.track.id } })).not.toBeNull();

    // Removing again finds nothing; seeding again starts clean.
    expect((await removeDemo(ctx.prisma)).removed).toEqual({});
    await seed();
    expect((await counts()).students).toBe(before.students + 24);
  });

  it('removes nothing when real data still depends on demo data', async () => {
    const real = await realData();
    await seed();
    // A real student moved into a seeded cohort.
    await ctx.prisma.student.update({
      where: { userId: real.student.id },
      data: { cohortId: demoId('cohort:current') },
    });
    const before = await counts();
    await expect(removeDemo(ctx.prisma)).rejects.toThrow(DemoRemovalBlockedError);
    expect(await counts()).toEqual(before);
  });
});
