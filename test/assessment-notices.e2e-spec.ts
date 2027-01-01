import { ClsService } from 'nestjs-cls';
import { newId } from '../src/common/utils/id.util';
import {
  ApplicationStatus,
  AssessmentAssignmentStatus,
  AssessmentDistributionStatus,
  AssessmentStatus,
  CohortStatus,
  TrackStatus,
} from '../src/generated/prisma/enums';
import { AssessmentNoticesService } from '../src/modules/applications/assessment-notices.service';
import { createTestApp, lastEmailTo, resetState, TestContext } from './helpers/test-app';

// Wednesday 20 January 2027, noon in Lagos.
const NOW = '2027-01-20T12:00:00+01:00';

describe('Assessment notices', () => {
  let ctx: TestContext;
  let cohortId: string;
  let trackId: string;
  let assessmentId: string;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    ctx.clock.set(NOW);
    await resetState(ctx);
    trackId = (
      await ctx.prisma.track.create({
        data: { name: 'Cybersecurity', description: 'x', status: TrackStatus.ACTIVE, syllabus: [] },
      })
    ).id;
    cohortId = (
      await ctx.prisma.cohort.create({
        data: {
          name: 'Cohort 7',
          description: 'x',
          startDate: new Date('2027-03-01'),
          endDate: new Date('2027-09-01'),
          maxStudents: 30,
          status: CohortStatus.ACTIVE,
          tracks: { create: { trackId } },
        },
      })
    ).id;
    assessmentId = (
      await ctx.prisma.assessment.create({
        data: {
          id: newId(),
          courseType: 'cybersecurity',
          difficulty: 'beginner',
          questionType: 'multiple_choice',
          variant: 'application',
          numQuestions: 4,
          estimatedDuration: 60,
          status: AssessmentStatus.READY,
          cohortId,
          trackId,
        },
      })
    ).id;
  });

  const sweep = () =>
    ctx.app.get(ClsService).run(() => ctx.app.get(AssessmentNoticesService).sweep());
  const test = (until: string, status: AssessmentDistributionStatus = 'ACTIVE') =>
    ctx.prisma.assessmentDistribution.create({
      data: {
        id: newId(),
        assessmentId,
        title: 'Entry test',
        cohortId,
        trackId,
        status,
        availableFrom: new Date('2027-01-10T08:00:00Z'),
        availableUntil: new Date(until),
        passingScore: 50,
      },
    });
  const applicant = (email: string, status: ApplicationStatus = 'ASSESSMENT_SCHEDULED') =>
    ctx.prisma.application.create({
      data: { applicantEmail: email, firstName: 'Ada', lastName: 'Obi', status, cohortId, trackId },
    });
  const emailsTo = (email: string) =>
    ctx.prisma.emailOutbox.findMany({ where: { toEmail: email }, select: { templateKey: true } });
  const marked = async (
    distributionId: string,
    application: { id: string; applicantEmail: string },
    correct: number,
  ) => {
    const assignment = await ctx.prisma.assessmentAssignment.create({
      data: {
        id: newId(),
        distributionId,
        assessmentId,
        applicationId: application.id,
        email: application.applicantEmail,
        name: 'Ada Obi',
        status: AssessmentAssignmentStatus.COMPLETED,
        attemptsUsed: 1,
      },
    });
    await ctx.prisma.assessmentScore.create({
      data: {
        assessmentId,
        assignmentId: assignment.id,
        totalQuestions: 4,
        correctAnswers: correct,
        incorrectAnswers: 4 - correct,
        scorePercentage: (correct / 4) * 100,
        passed: correct >= 2,
        passingScore: 50,
        detailedResults: [],
        scoredAt: ctx.clock.now(),
      },
    });
  };

  it('reminds once, inside the reminder period only', async () => {
    await test('2027-01-30T08:00:00Z');
    await applicant('ada@example.com');
    await applicant('pending@example.com', ApplicationStatus.PENDING);

    // Ten days out: too early.
    expect(await sweep()).toEqual({ reminder: 0, expired: 0, graded: 0, failed: 0 });

    ctx.clock.set('2027-01-28T08:00:00Z');
    expect(await sweep()).toMatchObject({ reminder: 1, expired: 0, graded: 0 });
    const email = await lastEmailTo(ctx, 'ada@example.com');
    expect(email).toMatchObject({
      templateKey: 'assessment-reminder',
      subject: 'Reminder: Your Assessment is Still Pending - Heirs Tech Academy',
    });
    expect(email?.payload.data).toMatchObject({
      Name: 'Ada',
      ProgrammeName: 'Cybersecurity Training Programme',
      DaysRemaining: '2 days',
      AssessmentDeadline: expect.stringContaining('30 January 2027'),
      AssessmentUrl: expect.stringContaining('/application/tracking/'),
    });

    // Another look sends nothing more, and applicants not waiting on a test are left alone.
    expect(await sweep()).toMatchObject({ reminder: 0 });
    expect(await emailsTo('ada@example.com')).toHaveLength(1);
    expect(await emailsTo('pending@example.com')).toHaveLength(0);
  });

  it('tells an applicant when the test closed unsat, by date or by hand', async () => {
    const live = await test('2027-01-30T08:00:00Z');
    await applicant('ada@example.com');

    ctx.clock.set('2027-01-30T09:00:00Z');
    expect(await sweep()).toMatchObject({ reminder: 0, expired: 1 });
    const email = await lastEmailTo(ctx, 'ada@example.com');
    expect(email?.templateKey).toBe('assessment-expired');
    expect(email?.payload.data.AssessmentDeadline).toContain('30 January 2027');
    expect(await sweep()).toMatchObject({ expired: 0 });

    // Closed early by an admin: no date is quoted.
    await resetNotices();
    ctx.clock.set(NOW);
    await ctx.prisma.assessmentDistribution.update({
      where: { id: live.id },
      data: { status: AssessmentDistributionStatus.CLOSED },
    });
    expect(await sweep()).toMatchObject({ expired: 1 });
    const early = await lastEmailTo(ctx, 'ada@example.com');
    expect(early?.payload.data.AssessmentDeadline).toBe('the published deadline');
  });

  const resetNotices = async () => {
    await ctx.prisma.applicationNotice.deleteMany();
    await ctx.prisma.emailOutbox.deleteMany();
  };

  it('says nothing when a cohort never had a test', async () => {
    await applicant('ada@example.com');
    expect(await sweep()).toEqual({ reminder: 0, expired: 0, graded: 0, failed: 0 });
  });

  it('sends the result once, and never chases someone who has sat the test', async () => {
    const live = await test('2027-01-21T08:00:00Z');
    const ada = await applicant('ada@example.com', ApplicationStatus.ASSESSMENT_SUBMITTED);
    const bola = await applicant('bola@example.com', ApplicationStatus.ASSESSMENT_SUBMITTED);
    await marked(live.id, ada, 3);
    await marked(live.id, bola, 1);

    // The window closes tomorrow, yet neither gets a reminder.
    expect(await sweep()).toEqual({ reminder: 0, expired: 0, graded: 2, failed: 0 });
    const passed = await lastEmailTo(ctx, 'ada@example.com');
    expect(passed).toMatchObject({
      templateKey: 'assessment-graded',
      subject: 'Your Assessment Results - Heirs Tech Academy',
    });
    expect(passed?.payload.data).toMatchObject({
      AssessmentScore: '3 / 4',
      AssessmentPercentage: '75',
      AssessmentGrade: 'Pass (50% required)',
    });
    const failed = await lastEmailTo(ctx, 'bola@example.com');
    expect(failed?.payload.data).toMatchObject({
      AssessmentScore: '1 / 4',
      AssessmentGrade: 'Fail (50% required)',
    });

    ctx.clock.set('2027-01-22T08:00:00Z');
    expect(await sweep()).toEqual({ reminder: 0, expired: 0, graded: 0, failed: 0 });
    expect(await emailsTo('ada@example.com')).toHaveLength(1);
  });

  it('sends one email when two sweeps run at once', async () => {
    await test('2027-01-21T08:00:00Z');
    await applicant('ada@example.com');
    const [first, second] = await Promise.all([sweep(), sweep()]);
    expect(first.reminder + second.reminder).toBe(1);
    expect(first.failed + second.failed).toBe(0);
    expect(await emailsTo('ada@example.com')).toHaveLength(1);
  });
});
