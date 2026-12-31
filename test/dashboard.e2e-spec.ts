import request from 'supertest';
import {
  ApplicationStatus,
  CohortStatus,
  ProgressStatus,
  Role,
  StudentStatus,
  TrackStatus,
} from '../src/generated/prisma/enums';
import {
  auth,
  createTestApp,
  createUser,
  insertUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

// Wednesday 20 January 2027, noon in Lagos.
const NOW = '2027-01-20T12:00:00+01:00';

describe('Dashboards', () => {
  let ctx: TestContext;
  let admin: TestUser;
  let cyber: string;
  let cloud: string;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    ctx.clock.set(NOW);
    await resetState(ctx);
    admin = await createUser(ctx, Role.ADMIN);
    const track = async (name: string) =>
      (
        await ctx.prisma.track.create({
          data: { name, description: 'x', status: TrackStatus.ACTIVE, syllabus: [] },
        })
      ).id;
    cyber = await track('Cybersecurity');
    cloud = await track('Cloud');
  });

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  const cohort = (name: string, status: CohortStatus, startDate: string, endDate: string) =>
    ctx.prisma.cohort.create({
      data: {
        name,
        description: 'x',
        startDate: new Date(startDate),
        endDate: new Date(endDate),
        maxStudents: 40,
        status,
        tracks: { create: [{ trackId: cyber }, { trackId: cloud }] },
      },
    });
  let meetings = 0;
  /**
   * A one-hour meeting for a track with one person invited and marked: true present, false
   * absent, null not marked yet.
   */
  const meeting = async (
    at: Date,
    trackId: string,
    user: { id: string; email: string },
    attended: boolean | null,
    status = 'scheduled',
  ) => {
    meetings += 1;
    return ctx.prisma.meeting.create({
      data: {
        id: `0190c000-0000-7000-8000-${String(meetings).padStart(12, '0')}`,
        title: 'Class',
        meetingType: 'scheduled',
        status,
        startTime: at,
        endTime: new Date(at.getTime() + 3_600_000),
        timezone: 'Africa/Lagos',
        provider: 'zoom',
        providerMeetingId: `z-${meetings}`,
        joinUrl: 'https://zoom.example/j/1',
        trackId,
        organizerId: admin.id,
        organizerEmail: admin.email,
        organizerName: 'Admin',
        createdAt: at,
        updatedAt: at,
        participants: {
          create: [
            { email: admin.email, userId: admin.id, role: 'organizer', attended: true },
            { email: user.email, userId: user.id, role: 'attendee', attended },
          ],
        },
      },
    });
  };

  /**
   * A student in a cohort and track, enrolled on a course, with marks to count. Attendance is
   * a meeting per mark: `true` present, `false` absent.
   */
  const learner = async (
    cohortId: string,
    trackId: string,
    firstName: string,
    marks: { attendance?: boolean[]; scores?: (number | null)[] } = {},
  ) => {
    const user = await insertUser(ctx, Role.STUDENT, { firstName });
    const student = await ctx.prisma.student.update({
      where: { userId: user.id },
      data: { cohortId, trackId, status: StudentStatus.ENROLLED },
    });
    const course =
      (await ctx.prisma.course.findFirst()) ??
      (await ctx.prisma.course.create({ data: { code: 'SEC101', title: 'Networks' } }));
    const enrollment = await ctx.prisma.enrollment.create({
      data: { studentId: student.id, courseId: course.id, startDate: new Date('2027-01-04') },
    });
    // Tuesday 19, Monday 18, Sunday 17 ... of January 2027, an hour from 09:00 UTC.
    for (const [i, attended] of (marks.attendance ?? []).entries()) {
      await meeting(new Date(Date.UTC(2027, 0, 19 - i, 9)), trackId, user, attended);
    }
    // The old course register is not read any more: this row changes nothing.
    await ctx.prisma.attendanceRecord.create({
      data: { enrollmentId: enrollment.id, sessionDate: new Date('2027-01-11'), status: 'ABSENT' },
    });
    await ctx.prisma.progressSnapshot.createMany({
      data: (marks.scores ?? []).map((score, i) => ({
        enrollmentId: enrollment.id,
        milestone: `Module ${i + 1}`,
        status: score === null ? ProgressStatus.IN_PROGRESS : ProgressStatus.COMPLETED,
        score,
        recordedAt: new Date(Date.UTC(2027, 0, 12 + i, 10)),
      })),
    });
    return { user, student };
  };

  describe('admin', () => {
    it('is all zeros when there is no cohort', async () => {
      const res = await api().get('/api/v1/dashboard').set(as(admin)).expect(200);
      expect(res.body.data).toEqual({
        phase: 'applications',
        currentCohort: null,
        metrics: { totalApplications: 0, pendingReviews: 0, assessmentsScheduled: 0 },
        applicationStatusDistribution: [],
        applicationsTrend: [],
        recentApplications: [],
      });
    });

    it('shows applications while the current cohort has not started', async () => {
      const next = await cohort('Cohort 8', CohortStatus.UPCOMING, '2027-03-01', '2027-09-01');
      const other = await cohort('Old cohort', CohortStatus.COMPLETED, '2026-01-01', '2026-06-01');
      const apply = (email: string, status: ApplicationStatus, at: string, cohortId = next.id) =>
        ctx.prisma.application.create({
          data: {
            applicantEmail: email,
            firstName: 'A',
            lastName: email[0],
            status,
            cohortId,
            submittedAt: new Date(at),
          },
        });
      await apply('a@example.com', ApplicationStatus.PENDING, '2027-01-19T10:00:00Z');
      await apply('b@example.com', ApplicationStatus.REVIEWING, '2027-01-05T10:00:00Z');
      await apply('c@example.com', ApplicationStatus.ASSESSMENT_SCHEDULED, '2026-12-31T23:30:00Z');
      await apply('d@example.com', ApplicationStatus.REJECTED, '2026-11-10T10:00:00Z');
      await apply('z@example.com', ApplicationStatus.PENDING, '2027-01-19T10:00:00Z', other.id);

      const res = await api().get('/api/v1/dashboard').set(as(admin)).expect(200);
      const data = res.body.data;
      expect(data).toMatchObject({
        phase: 'applications',
        currentCohort: {
          id: next.id,
          name: 'Cohort 8',
          progress: 0,
          studentCount: 0,
          maxStudents: 40,
        },
        metrics: { totalApplications: 4, pendingReviews: 2, assessmentsScheduled: 1 },
      });
      expect(data.applicationStatusDistribution).toEqual([
        { status: 'PENDING', count: 1, color: '#f59e0b' },
        { status: 'REVIEWING', count: 1, color: '#8b5cf6' },
        { status: 'REJECTED', count: 1, color: '#ef4444' },
        { status: 'ASSESSMENT_SCHEDULED', count: 1, color: '#3b82f6' },
      ]);
      // Twelve months ending this one. 31 December 23:30 UTC is already January in Lagos.
      expect(data.applicationsTrend).toHaveLength(12);
      expect(data.applicationsTrend.slice(-3)).toEqual([
        { month: 'Nov', count: 1 },
        { month: 'Dec', count: 0 },
        { month: 'Jan', count: 3 },
      ]);
      expect(data.recentApplications[0]).toMatchObject({
        name: 'A a',
        cohortName: 'Cohort 8',
        status: 'PENDING',
      });
      expect(data.recentApplications).toHaveLength(4);
    });

    it('shows students once the cohort is running', async () => {
      const running = await cohort('Cohort 7', CohortStatus.ACTIVE, '2027-01-04', '2027-02-05');
      const ada = await learner(running.id, cyber, 'Ada', {
        attendance: [true, true, true],
        scores: [90, 80],
      });
      await learner(running.id, cloud, 'Bola', { attendance: [false, false], scores: [60, null] });
      const chi = await learner(running.id, cloud, 'Chi');
      // Invited but not marked, and a cancelled meeting: neither counts.
      await meeting(new Date('2027-01-19T12:00:00Z'), cloud, chi.user, null);
      await meeting(new Date('2027-01-19T14:00:00Z'), cloud, chi.user, false, 'cancelled');

      const res = await api().get('/api/v1/dashboard').set(as(admin)).expect(200);
      expect(res.body.data).toMatchObject({
        phase: 'cohort',
        // 16 of 32 days in.
        currentCohort: { id: running.id, studentCount: 3, progress: 51 },
        metrics: {
          totalStudents: 3,
          activeStudents: 3,
          attendanceRate: 60,
          attendanceRecords: 5,
          completionRate: 0,
          overallProgress: 75,
        },
        attendanceSummary: { present: 3, absent: 2 },
        enrollmentStatusDistribution: [{ status: 'ACTIVE', count: 3, color: '#3b82f6' }],
      });
      expect(res.body.data.topPerformers.map((p: { name: string }) => p.name)).toEqual([
        'Ada Adebayo',
        'Bola Adebayo',
        'Chi Adebayo',
      ]);
      expect(res.body.data.topPerformers[0]).toMatchObject({
        id: ada.student.id,
        avgScore: 85,
        completedMilestones: 2,
        totalMilestones: 2,
      });
      expect(res.body.data.recentActivity).toHaveLength(9);
      expect(res.body.data.recentActivity[0]).toMatchObject({
        type: 'attendance',
        detail: expect.stringMatching(/^Marked (present|absent) at Class$/),
        // Dated by the end of the meeting.
        recordedAt: '2027-01-19T10:00:00.000Z',
      });

      // A cohort with students and nothing marked: the count says so, where the rate cannot.
      await ctx.prisma.meetingParticipant.updateMany({ data: { attended: null } });
      const unmarked = await api().get('/api/v1/dashboard').set(as(admin)).expect(200);
      expect(unmarked.body.data.metrics).toMatchObject({ attendanceRate: 0, attendanceRecords: 0 });
      expect(unmarked.body.data.attendanceSummary).toEqual({ present: 0, absent: 0 });
    });
  });

  it('gives a student their own figures', async () => {
    const running = await cohort('Cohort 7', CohortStatus.ACTIVE, '2027-01-04', '2027-02-05');
    const ada = await learner(running.id, cyber, 'Ada', {
      attendance: [true, false, true, true],
      scores: [90, null, null],
    });
    await learner(running.id, cyber, 'Bola', { attendance: [false], scores: [10] });
    // Her next meeting, and one that was cancelled.
    const next = await meeting(new Date('2027-01-22T09:00:00Z'), cyber, ada.user, null);
    await meeting(new Date('2027-01-21T09:00:00Z'), cyber, ada.user, null, 'cancelled');
    const adaToken = (
      (await request(ctx.http)
        .post('/api/v1/auth/login')
        .send({ email: ada.user.email, password: 'CorrectHorse42!' })) as {
        body: { data: { token: string } };
      }
    ).body.data.token;

    const res = await api().get('/api/v1/dashboard/student').set(auth(adaToken)).expect(200);
    expect(res.body.data).toMatchObject({
      // Present at three of the four meetings she has been marked for; Bola's are not hers.
      metrics: {
        attendanceRate: 75,
        attendanceRecords: 4,
        coursesEnrolled: 1,
        assignmentsPending: 2,
        overallProgress: 33.3,
      },
      cohort: { id: running.id, name: 'Cohort 7', progress: 51, trackName: 'Cybersecurity' },
      upcomingSessions: [
        {
          id: next.id,
          title: 'Class',
          sessionDate: '2027-01-22T09:00:00.000Z',
          endTime: '2027-01-22T10:00:00.000Z',
          timezone: 'Africa/Lagos',
        },
      ],
    });
    expect(res.body.data.recentProgress).toHaveLength(3);
    expect(res.body.data.recentProgress[0]).toMatchObject({
      milestone: 'Module 3',
      courseName: 'Networks',
    });

    await api().get('/api/v1/dashboard/student').set(as(admin)).expect(403);
    await api().get('/api/v1/dashboard').set(auth(adaToken)).expect(403);
    await api().get('/api/v1/dashboard/trainer').set(auth(adaToken)).expect(403);
    await api().get('/api/v1/dashboard/student').expect(401);
  });

  it('gives a trainer the cohorts and students of their own tracks', async () => {
    const running = await cohort('Cohort 7', CohortStatus.ACTIVE, '2027-01-04', '2027-02-05');
    // Meetings fall on Tue 19, Mon 18 (this week) and Sun 17 (last week).
    const ada = await learner(running.id, cyber, 'Ada', {
      attendance: [true, true, false],
      scores: [70],
    });
    await learner(running.id, cloud, 'Bola', { attendance: [false, false], scores: [50] });
    // A cancelled meeting this week is not a session.
    await meeting(new Date('2027-01-21T09:00:00Z'), cyber, ada.user, null, 'cancelled');
    const tutor = await createUser(ctx, Role.TUTOR);
    await ctx.prisma.tutor.create({
      data: { userId: tutor.id, tracks: { create: { trackId: cyber } } },
    });

    const res = await api().get('/api/v1/dashboard/trainer').set(as(tutor)).expect(200);
    expect(res.body.data).toMatchObject({
      metrics: {
        totalStudents: 1,
        cohortsAssigned: 1,
        // The two cybersecurity meetings this week; the cloud ones are not theirs.
        sessionsThisWeek: 2,
        averageAttendanceRate: 66.7,
        attendanceRecords: 3,
      },
      assignedCohorts: [
        {
          id: running.id,
          name: 'Cohort 7',
          studentCount: 1,
          trackName: 'Cybersecurity',
          progress: 51,
        },
      ],
    });
    const names = (res.body.data.recentStudentActivity as { studentName: string }[]).map(
      (a) => a.studentName,
    );
    expect(new Set(names)).toEqual(new Set(['Ada Adebayo']));

    // A trainer with no tracks yet sees an empty dashboard, not an error.
    const idle = await createUser(ctx, Role.TRAINER);
    const empty = await api().get('/api/v1/dashboard/trainer').set(as(idle)).expect(200);
    expect(empty.body.data).toEqual({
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
    });
    await api().get('/api/v1/dashboard/trainer').set(as(admin)).expect(403);
  });

  it('gives the super admin the platform’s health, and nobody else', async () => {
    const owner = await createUser(ctx, Role.SUPER_ADMIN);
    const log = (statusCode: number, at: string, duration = 100) =>
      ctx.prisma.auditLog.create({
        data: {
          method: 'POST',
          path: '/api/v1/tracks',
          statusCode,
          duration,
          userEmail: admin.email,
          createdAt: new Date(at),
        },
      });
    await ctx.prisma.auditLog.deleteMany();
    // Accounts are stamped by the database's clock, not the test's: one joined this week.
    await ctx.prisma.user.updateMany({ data: { createdAt: new Date('2026-06-01T00:00:00Z') } });
    await ctx.prisma.user.update({
      where: { id: owner.id },
      data: { createdAt: new Date('2027-01-15T00:00:00Z') },
    });
    await log(201, '2027-01-20T10:10:00Z', 50);
    await log(400, '2027-01-20T10:50:00Z', 150);
    await log(500, '2027-01-19T23:30:00Z', 100);
    await log(200, '2027-01-18T10:00:00Z');
    // A student export is on the audit log as a read. It is not a change, so it is in none of
    // these figures, and a slow one does not move the response time.
    await ctx.prisma.auditLog.create({
      data: {
        method: 'GET',
        path: '/api/v1/students/export?rows=5000&total=5002&truncated=true',
        statusCode: 200,
        duration: 9000,
        userEmail: admin.email,
        createdAt: new Date('2027-01-20T10:20:00Z'),
      },
    });
    await ctx.outbox.enqueue({
      template: 'password-reset',
      to: 'someone@example.com',
      subject: 'Reset',
      data: {},
    });

    const res = await api().get('/api/v1/dashboard/superadmin').set(as(owner)).expect(200);
    const data = res.body.data;
    expect(data.apiHealth).toEqual({
      totalRequests: 3,
      successCount: 1,
      clientErrors: 1,
      serverErrors: 1,
      avgResponseTime: 100,
    });
    expect(data.requestTrend).toHaveLength(24);
    // 10:10 and 10:50 UTC are both in the 11:00 hour in Lagos; "now" is noon there.
    expect(data.requestTrend.slice(-2)).toEqual([
      { hour: '11:00', count: 2 },
      { hour: '12:00', count: 0 },
    ]);
    expect(data.requestTrend.find((h: { hour: string }) => h.hour === '00:00')).toEqual({
      hour: '00:00',
      count: 1,
    });
    expect(data.recentErrors).toHaveLength(2);
    expect(data.recentErrors[0]).toMatchObject({
      statusCode: 400,
      method: 'POST',
      userEmail: admin.email,
    });
    expect(data.users).toMatchObject({
      total: 2,
      byRole: [
        { role: 'SUPER_ADMIN', count: 1 },
        { role: 'ADMIN', count: 1 },
      ],
      byStatus: [{ status: 'ACTIVE', count: 2 }],
      recentSignups: 1,
      lockedAccounts: 0,
    });
    expect(data.emailHealth).toEqual({
      totalSent: 1,
      successCount: 0,
      failCount: 0,
      pendingCount: 1,
    });

    await api().get('/api/v1/dashboard/superadmin').set(as(admin)).expect(403);
    // The super admin also gets the admin dashboard.
    await api().get('/api/v1/dashboard').set(as(owner)).expect(200);
  });
});
