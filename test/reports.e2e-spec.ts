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

  let meetings = 0;
  /** A meeting with one person invited and marked (`null`: not marked yet). */
  const meeting = async (
    at: Date,
    user: { id: string; email: string },
    attended: boolean | null,
    status = 'scheduled',
  ) => {
    meetings += 1;
    await ctx.prisma.meeting.create({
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
    // Attendance is read from meetings. One meeting per mark, an hour from 09:00 UTC on
    // Tuesday 19, Monday 18 (this week), Sunday 17 (last week) of January 2027.
    for (const [i, status] of (marks.attendance ?? []).entries()) {
      await meeting(
        new Date(Date.UTC(2027, 0, 19 - i, 9)),
        user,
        status !== AttendanceStatus.ABSENT,
      );
    }
    await ctx.prisma.progressSnapshot.createMany({
      data: (marks.scores ?? []).map((score, i) => ({
        enrollmentId: enrollment.id,
        milestone: `Module ${i + 1}`,
        status: score === null ? ProgressStatus.IN_PROGRESS : ProgressStatus.COMPLETED,
        score,
      })),
    });
    return { ...student, email: user.email };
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
    const ada = await learner(running, cyber, 'Ada', {
      attendance: [PRESENT, LATE, ABSENT],
      scores: [95, 85],
    });
    await learner(running, cloud, 'Bola', { attendance: [ABSENT, ABSENT], scores: [55, null] });
    // None of these count: not marked, cancelled, not over yet, and a row in the old course
    // register, which nothing reads any more.
    const person = { id: ada.userId, email: ada.email };
    await meeting(new Date('2027-01-15T09:00:00Z'), person, null);
    await meeting(new Date('2027-01-15T12:00:00Z'), person, false, 'cancelled');
    await meeting(new Date('2027-01-25T09:00:00Z'), person, false);
    const enrollment = await ctx.prisma.enrollment.findFirstOrThrow({
      where: { studentId: ada.id },
    });
    await ctx.prisma.attendanceRecord.create({
      data: { enrollmentId: enrollment.id, sessionDate: new Date('2027-01-19'), status: ABSENT },
    });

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
      enrolledStudents: 2,
      avgCompletionRate: 0,
      enrollments: 2,
      avgGrade: 78.3,
      gradedRecords: 3,
      overallAttendanceRate: 40,
      attendanceRecords: 5,
    });
    expect(data.applicationFunnel).toEqual([
      { stage: 'Applications received', value: 6 },
      { stage: 'Under review', value: 4 },
      { stage: 'Assessed', value: 3 },
      { stage: 'Offers extended', value: 3 },
      // Accepted offers, which is not the count of enrolled students above.
      { stage: 'Admission accepted', value: 2 },
    ]);
    expect(data.applicationStatus).toEqual(
      expect.arrayContaining([
        { status: 'ADMISSION_ACCEPTED', count: 2 },
        { status: 'REJECTED', count: 1 },
      ]),
    );
    expect(data.applicationStatus).toHaveLength(5);
    // Six months ending this one; 31 December 23:30 UTC is already January in Lagos.
    expect(data.applicationTrend).toEqual([
      { month: 'Aug', applications: 1, accepted: 0 },
      { month: 'Sep', applications: 0, accepted: 0 },
      { month: 'Oct', applications: 0, accepted: 0 },
      { month: 'Nov', applications: 0, accepted: 0 },
      { month: 'Dec', applications: 2, accepted: 1 },
      { month: 'Jan', applications: 3, accepted: 1 },
    ]);
    // Running and upcoming cohorts only, earliest first; the finished one is left out.
    expect(data.cohortProgress).toEqual([
      {
        cohort: 'Cohort 7',
        progress: 75,
        progressRecords: 4,
        completion: 0,
        enrollments: 2,
        avgGrade: 78.3,
        gradedRecords: 3,
      },
      // Nothing recorded for the upcoming cohort: the zeros are not rates of zero.
      {
        cohort: 'Cohort 8',
        progress: 0,
        progressRecords: 0,
        completion: 0,
        enrollments: 0,
        avgGrade: 0,
        gradedRecords: 0,
      },
    ]);
    expect(data.cohortAttendance).toEqual([
      { cohort: 'Cohort 7', rate: 40, records: 5, target: 85 },
      { cohort: 'Cohort 8', rate: 0, records: 0, target: 85 },
    ]);
    expect(data.cohorts.map((c: { name: string }) => c.name)).toEqual(['Cohort 8', 'Cohort 7']);
    // No colours: the portal owns how the figures look.
    expect(JSON.stringify(data)).not.toMatch(/#[0-9a-f]{6}/i);
    // Ada has finished both milestones, Bola one of two.
    expect(data.studentDistribution).toEqual([
      { range: '0-25%', count: 0 },
      { range: '26-50%', count: 1 },
      { range: '51-75%', count: 0 },
      { range: '76-100%', count: 1 },
    ]);
    // Sunday 17 falls in the week before Monday 18 and Tuesday 19.
    expect(data.attendanceTrend).toEqual([
      { period: 'Week 1', weekStart: '2027-01-11', rate: 0, records: 1 },
      { period: 'Week 2', weekStart: '2027-01-18', rate: 50, records: 4 },
    ]);
    expect(data.gradeDistribution).toEqual([
      { grade: 'A (90-100)', count: 1 },
      { grade: 'B (80-89)', count: 1 },
      { grade: 'C (70-79)', count: 0 },
      { grade: 'D (60-69)', count: 0 },
      { grade: 'F (<60)', count: 1 },
    ]);
    expect(data.assessmentPerformance).toEqual([
      { module: 'Module 1', avgScore: 75, passRate: 50 },
      { module: 'Module 2', avgScore: 85, passRate: 100 },
    ]);
  });

  it('narrows to a cohort or a track', async () => {
    const byTrack = await api().get(`/api/v1/reports?trackId=${cloud}`).set(as(admin)).expect(200);
    expect(byTrack.body.data.metrics).toEqual({
      enrolledStudents: 1,
      avgCompletionRate: 0,
      enrollments: 1,
      avgGrade: 55,
      gradedRecords: 1,
      // Two sessions marked and both absent: a real 0%, unlike a cohort with no records.
      overallAttendanceRate: 0,
      attendanceRecords: 2,
    });
    expect(byTrack.body.data.applicationFunnel[0].value).toBe(2);
    expect(byTrack.body.data.cohortProgress[0]).toEqual({
      cohort: 'Cohort 7',
      progress: 50,
      progressRecords: 2,
      completion: 0,
      enrollments: 1,
      avgGrade: 55,
      gradedRecords: 1,
    });
    expect(byTrack.body.data.cohortAttendance[0]).toEqual({
      cohort: 'Cohort 7',
      rate: 0,
      records: 2,
      target: 85,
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
      enrolledStudents: 1,
      avgCompletionRate: 0,
      enrollments: 1,
      avgGrade: 90,
      gradedRecords: 2,
      overallAttendanceRate: 66.7,
      attendanceRecords: 3,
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
    expect(empty.body.data.metrics.enrolledStudents).toBe(0);
    expect(empty.body.data.applicationFunnel[0].value).toBe(0);
    expect(empty.body.data.cohorts).toEqual([]);

    const student = await createUser(ctx, Role.STUDENT);
    await api().get('/api/v1/reports').set(as(student)).expect(403);
    await api().get('/api/v1/reports').expect(401);
  });
});
