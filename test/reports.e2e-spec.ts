import request from 'supertest';
import {
  ApplicationStatus,
  AttendanceStatus,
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

describe('Reports', () => {
  let ctx: TestContext;
  let admin: TestUser;
  let cyber: string;
  let cloud: string;
  let running: string;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
  });
  afterAll(async () => ctx.app.close());

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);

  const learner = async (
    cohortId: string,
    trackId: string,
    firstName: string,
    marks: { attendance?: AttendanceStatus[]; scores?: (number | null)[] } = {},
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
    await ctx.prisma.attendanceRecord.createMany({
      data: (marks.attendance ?? []).map((status, i) => ({
        enrollmentId: enrollment.id,
        // Tuesday 19, Monday 18 (this week), Sunday 17 (last week) of January 2027.
        sessionDate: new Date(Date.UTC(2027, 0, 19 - i, 9)),
        status,
      })),
    });
    await ctx.prisma.progressSnapshot.createMany({
      data: (marks.scores ?? []).map((score, i) => ({
        enrollmentId: enrollment.id,
        milestone: `Module ${i + 1}`,
        status: score === null ? ProgressStatus.IN_PROGRESS : ProgressStatus.COMPLETED,
        score,
      })),
    });
    return student;
  };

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
    const cohort = (name: string, status: CohortStatus, start: string, tracks: string[]) =>
      ctx.prisma.cohort.create({
        data: {
          name,
          description: 'x',
          startDate: new Date(start),
          endDate: new Date('2027-09-01'),
          maxStudents: 40,
          status,
          tracks: { create: tracks.map((trackId) => ({ trackId })) },
        },
      });
    running = (await cohort('Cohort 7', CohortStatus.ACTIVE, '2027-01-04', [cyber, cloud])).id;
    const next = await cohort('Cohort 8', CohortStatus.UPCOMING, '2027-03-01', [cloud]);
    await cohort('Cohort 6', CohortStatus.COMPLETED, '2026-01-04', [cyber]);

    const { PRESENT, LATE, ABSENT } = AttendanceStatus;
    await learner(running, cyber, 'Ada', { attendance: [PRESENT, LATE, ABSENT], scores: [95, 85] });
    await learner(running, cloud, 'Bola', { attendance: [ABSENT, ABSENT], scores: [55, null] });

    const apply = (
      n: number,
      status: ApplicationStatus,
      trackId: string,
      at: string,
      cohortId = running,
    ) =>
      ctx.prisma.application.create({
        data: {
          applicantEmail: `a${n}@example.com`,
          firstName: 'Applicant',
          lastName: String(n),
          status,
          cohortId,
          trackId,
          submittedAt: new Date(at),
        },
      });
    await apply(1, ApplicationStatus.PENDING, cyber, '2027-01-10T10:00:00Z');
    await apply(2, ApplicationStatus.REVIEWING, cyber, '2027-01-11T10:00:00Z');
    await apply(3, ApplicationStatus.ADMISSION_OFFERED, cyber, '2026-12-05T10:00:00Z');
    await apply(4, ApplicationStatus.ADMISSION_ACCEPTED, cyber, '2026-12-06T10:00:00Z');
    await apply(5, ApplicationStatus.ADMISSION_ACCEPTED, cloud, '2026-12-31T23:30:00Z');
    await apply(6, ApplicationStatus.REJECTED, cloud, '2026-08-10T10:00:00Z', next.id);
  });

  it('reports on everything for an admin', async () => {
    const res = await api().get('/api/v1/reports').set(as(admin)).expect(200);
    const data = res.body.data;
    expect(data.metrics).toEqual({
      totalStudents: 2,
      avgCompletionRate: 0,
      avgGrade: 78.3,
      overallAttendanceRate: 40,
    });
    expect(data.applicationFunnel).toEqual([
      { stage: 'Applications Received', value: 6, fill: '#3b82f6' },
      { stage: 'Under Review', value: 4, fill: '#8b5cf6' },
      { stage: 'Assessed', value: 3, fill: '#10b981' },
      { stage: 'Offers Extended', value: 3, fill: '#f59e0b' },
      { stage: 'Enrolled', value: 2, fill: '#ef4444' },
    ]);
    expect(data.applicationStatus).toEqual(
      expect.arrayContaining([
        { status: 'ADMISSION_ACCEPTED', count: 2, color: '#22c55e' },
        { status: 'REJECTED', count: 1, color: '#ef4444' },
      ]),
    );
    expect(data.applicationStatus).toHaveLength(5);
    // Six months ending this one; 31 December 23:30 UTC is already January in Lagos.
    expect(data.applicationTrend).toEqual([
      { month: 'Aug', applications: 1, enrolled: 0 },
      { month: 'Sep', applications: 0, enrolled: 0 },
      { month: 'Oct', applications: 0, enrolled: 0 },
      { month: 'Nov', applications: 0, enrolled: 0 },
      { month: 'Dec', applications: 2, enrolled: 1 },
      { month: 'Jan', applications: 3, enrolled: 1 },
    ]);
    // Running and upcoming cohorts only, earliest first; the finished one is left out.
    expect(data.cohortProgress).toEqual([
      { cohort: 'Cohort 7', progress: 75, completion: 0, avgGrade: 78.3 },
      { cohort: 'Cohort 8', progress: 0, completion: 0, avgGrade: 0 },
    ]);
    expect(data.cohortAttendance).toEqual([
      { cohort: 'Cohort 7', rate: 40, target: 85 },
      { cohort: 'Cohort 8', rate: 0, target: 85 },
    ]);
    expect(data.cohorts.map((c: { name: string }) => c.name)).toEqual(['Cohort 8', 'Cohort 7']);
    // Ada has finished both milestones, Bola one of two.
    expect(data.studentDistribution).toEqual([
      { range: '0-25%', count: 0 },
      { range: '26-50%', count: 1 },
      { range: '51-75%', count: 0 },
      { range: '76-100%', count: 1 },
    ]);
    // Sunday 17 falls in the week before Monday 18 and Tuesday 19.
    expect(data.attendanceTrend).toEqual([
      { period: 'Week 1', weekStart: '2027-01-11', rate: 0 },
      { period: 'Week 2', weekStart: '2027-01-18', rate: 50 },
    ]);
    expect(data.gradeDistribution).toEqual([
      { grade: 'A (90-100)', count: 1, color: '#10b981' },
      { grade: 'B (80-89)', count: 1, color: '#3b82f6' },
      { grade: 'C (70-79)', count: 0, color: '#f59e0b' },
      { grade: 'D (60-69)', count: 0, color: '#ef4444' },
      { grade: 'F (<60)', count: 1, color: '#6b7280' },
    ]);
    expect(data.assessmentPerformance).toEqual([
      { module: 'Module 1', avgScore: 75, passRate: 50 },
      { module: 'Module 2', avgScore: 85, passRate: 100 },
    ]);
  });

  it('narrows to a cohort or a track', async () => {
    const byTrack = await api().get(`/api/v1/reports?trackId=${cloud}`).set(as(admin)).expect(200);
    expect(byTrack.body.data.metrics).toEqual({
      totalStudents: 1,
      avgCompletionRate: 0,
      avgGrade: 55,
      overallAttendanceRate: 0,
    });
    expect(byTrack.body.data.applicationFunnel[0].value).toBe(2);
    expect(byTrack.body.data.cohortProgress[0]).toEqual({
      cohort: 'Cohort 7',
      progress: 50,
      completion: 0,
      avgGrade: 55,
    });

    const byCohort = await api()
      .get(`/api/v1/reports?cohortId=${running}`)
      .set(as(admin))
      .expect(200);
    expect(byCohort.body.data.applicationFunnel[0].value).toBe(5);
    // The cohort comparison still lists every running cohort.
    expect(byCohort.body.data.cohortProgress).toHaveLength(2);

    const bad = await api().get('/api/v1/reports?cohortId=nope').set(as(admin)).expect(400);
    expect(bad.body.field).toBe('cohortId');
    // An injection attempt is a plain validation error, never SQL.
    await api()
      .get(`/api/v1/reports?trackId=${encodeURIComponent("x' OR '1'='1")}`)
      .set(as(admin))
      .expect(400);
  });

  it('keeps a tutor to the tracks they teach', async () => {
    const tutor = await createUser(ctx, Role.TUTOR);
    await ctx.prisma.tutor.create({
      data: { userId: tutor.id, tracks: { create: { trackId: cyber } } },
    });

    const res = await api().get('/api/v1/reports').set(as(tutor)).expect(200);
    expect(res.body.data.metrics).toEqual({
      totalStudents: 1,
      avgCompletionRate: 0,
      avgGrade: 90,
      overallAttendanceRate: 66.7,
    });
    expect(res.body.data.applicationFunnel[0].value).toBe(4);
    // Only cohorts that run their track.
    expect(res.body.data.cohorts.map((c: { name: string }) => c.name)).toEqual(['Cohort 7']);
    expect(res.body.data.assessmentPerformance).toEqual([
      { module: 'Module 1', avgScore: 95, passRate: 100 },
      { module: 'Module 2', avgScore: 85, passRate: 100 },
    ]);

    await api().get(`/api/v1/reports?trackId=${cyber}`).set(as(tutor)).expect(200);
    await api().get(`/api/v1/reports?trackId=${cloud}`).set(as(tutor)).expect(403);

    // A trainer with no tracks sees nothing rather than everything.
    const idle = await createUser(ctx, Role.TRAINER);
    const empty = await api().get('/api/v1/reports').set(as(idle)).expect(200);
    expect(empty.body.data.metrics.totalStudents).toBe(0);
    expect(empty.body.data.applicationFunnel[0].value).toBe(0);
    expect(empty.body.data.cohorts).toEqual([]);

    const student = await createUser(ctx, Role.STUDENT);
    await api().get('/api/v1/reports').set(as(student)).expect(403);
    await api().get('/api/v1/reports').expect(401);
  });
});
