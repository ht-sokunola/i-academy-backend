import { ClsService } from 'nestjs-cls';
import request from 'supertest';
import { CohortStatus, Role, StudentStatus, TrackStatus } from '../src/generated/prisma/enums';
import { AssessmentGenerationService } from '../src/modules/assessments/assessment-generation.service';
import { StudentAssessmentNotices } from '../src/modules/notifications/student-assessment-notices.service';
import {
  auth,
  createTestApp,
  createUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

// Wednesday 20 January 2027, noon in Lagos (11:00 UTC).
const NOW = '2027-01-20T12:00:00+01:00';
const OPENS = '2027-01-19T08:00:00.000Z';
const CLOSES = '2027-01-27T08:00:00.000Z';
const TITLE = 'Week 3 quiz';
const ALL_ON = {
  email_enabled: true,
  update_emails: true,
  reminder_emails: true,
  result_emails: true,
  inbox_copy_emails: false,
};

/** The fake generator's answer key: question n has option `(n - 1) % 4` as its right answer. */
const rightAnswer = (n: number) => `Option ${'ABCD'[(n - 1) % 4]}${n}`;
const wrongAnswer = (n: number) => `Option ${'ABCD'[n % 4]}${n}`;

describe('Student assessment notices', () => {
  let ctx: TestContext;
  let admin: TestUser;
  let ada: TestUser;
  let bola: TestUser;
  let cohortId: string;
  let trackId: string;
  let assessmentId: string;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
  });
  afterAll(async () => ctx.app.close());

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  const sweep = () =>
    ctx.app.get(ClsService).run(() => ctx.app.get(StudentAssessmentNotices).sweep());
  const emailsTo = async (user: TestUser) =>
    (
      await ctx.prisma.emailOutbox.findMany({
        where: { toEmail: user.email },
        orderBy: { queuedAt: 'asc' },
      })
    ).map((row) => row.templateKey);
  const emailTo = async (user: TestUser, templateKey: string) => {
    const rows = await ctx.prisma.emailOutbox.findMany({
      where: { toEmail: user.email, templateKey },
      orderBy: { queuedAt: 'desc' },
    });
    return rows[0]
      ? {
          subject: rows[0].subject,
          userId: rows[0].userId,
          data: ctx.outbox.openPayload(rows[0].payloadEnc!).data,
        }
      : null;
  };
  const prefer = (user: TestUser, changes: Partial<typeof ALL_ON>) =>
    api()
      .put('/api/v1/notifications/preferences')
      .set(as(user))
      .send({ ...ALL_ON, ...changes })
      .expect(200);

  async function student(): Promise<TestUser> {
    const user = await createUser(ctx, Role.STUDENT);
    await ctx.prisma.student.update({ where: { userId: user.id }, data: { cohortId, trackId } });
    return user;
  }

  async function published(overrides: Record<string, unknown> = {}): Promise<string> {
    const created = await api()
      .post('/api/v1/assessments/distributions')
      .set(as(admin))
      .send({
        assessment_id: assessmentId,
        title: TITLE,
        description: 'Networks',
        target_type: 'GROUP',
        cohort_id: cohortId,
        track_id: trackId,
        available_from: OPENS,
        available_until: CLOSES,
        max_attempts: 1,
        passing_score: 50,
        time_limit_minutes: 30,
        is_proctored: false,
        ...overrides,
      })
      .expect(201);
    const id = created.body.data.distribution_id as string;
    await api().post(`/api/v1/assessments/distributions/${id}/publish`).set(as(admin)).expect(200);
    return id;
  }

  /** Sits the assessment with the first `correct` of its four questions right. */
  async function sits(user: TestUser, distributionId: string, correct: number): Promise<void> {
    const start = await api()
      .post('/api/v1/assessments/sessions/start')
      .set(as(user))
      .send({ distribution_id: distributionId })
      .expect(200);
    const answers = Object.fromEntries(
      [1, 2, 3, 4].map((n) => [`q${n}`, n <= correct ? rightAnswer(n) : wrongAnswer(n)]),
    );
    await api()
      .post(`/api/v1/assessments/sessions/${start.body.data.session_id}/submit`)
      .set(as(user))
      .send({ answers })
      .expect(200);
  }

  beforeEach(async () => {
    ctx.clock.set(NOW);
    await resetState(ctx);
    admin = await createUser(ctx, Role.ADMIN);
    trackId = (
      await ctx.prisma.track.create({
        data: {
          name: 'Cybersecurity',
          description: 'x',
          status: TrackStatus.ACTIVE,
          syllabus: [{ title: 'Networks', description: 'x' }],
        },
      })
    ).id;
    cohortId = (
      await ctx.prisma.cohort.create({
        data: {
          name: 'Cohort 7',
          description: 'x',
          startDate: new Date('2027-01-04'),
          endDate: new Date('2027-09-01'),
          maxStudents: 30,
          status: CohortStatus.ACTIVE,
          tracks: { create: { trackId } },
        },
      })
    ).id;
    ada = await student();
    bola = await student();
    const res = await api()
      .post('/api/v1/assessments/generate')
      .set(as(admin))
      .send({
        course_type: 'cybersecurity',
        difficulty: 'beginner',
        question_type: 'multiple_choice',
        num_questions: 4,
        candidate_level: 'string',
        focus_areas: ['string'],
        variant: 'track',
      })
      .expect(202);
    const taskId = res.body.data.task_id as string;
    await ctx.app.get(AssessmentGenerationService).run(taskId, true);
    const task = await api().get(`/api/v1/assessments/task/${taskId}`).expect(200);
    assessmentId = task.body.data.result.assessment_id as string;
  });

  describe('open', () => {
    it('tells each student the assessment was published for, once', async () => {
      await published();
      expect(await sweep()).toEqual({ assigned: 2, reminder: 0, expired: 0, graded: 0, failed: 0 });

      const email = await emailTo(ada, 'student-assessment-assigned');
      expect(email).toMatchObject({ subject: `New assessment: ${TITLE}`, userId: ada.id });
      expect(email?.data).toMatchObject({
        Name: 'Kemi',
        Email: ada.email,
        AssessmentTitle: TITLE,
        OpensAt: 'Open now',
        ClosesAt: expect.stringContaining('27 January 2027'),
        WindowSummary: expect.stringContaining('It is open now and closes on'),
        TimeAllowed: '30 minutes',
        AttemptsAllowed: '1 attempt',
        PassingScore: '50%',
        AssessmentUrl: 'https://portal.test/student/assessments',
      });
      expect(await emailsTo(bola)).toEqual(['student-assessment-assigned']);

      // However often the worker looks, and after a restart, nothing more is written.
      ctx.clock.set('2027-01-20T12:05:00+01:00');
      expect(await sweep()).toEqual({ assigned: 0, reminder: 0, expired: 0, graded: 0, failed: 0 });
      expect(await emailsTo(ada)).toEqual(['student-assessment-assigned']);
    });

    it('passes over a student who has withdrawn, unless it was given to them by name', async () => {
      await published();
      await published({
        target_type: 'INDIVIDUAL',
        recipients: [{ email: ada.email, name: 'Ada' }],
      });
      await ctx.prisma.student.updateMany({
        where: { userId: { in: [ada.id, bola.id] } },
        data: { status: StudentStatus.WITHDRAWN },
      });
      expect((await sweep()).assigned).toBe(1);
      expect(await emailsTo(ada)).toEqual(['student-assessment-assigned']);
      expect(await emailsTo(bola)).toEqual([]);
    });

    it('says when it opens if that is still to come', async () => {
      await published({ available_from: '2027-01-22T08:00:00.000Z' });
      await sweep();
      expect((await emailTo(ada, 'student-assessment-assigned'))?.data).toMatchObject({
        OpensAt: expect.stringContaining('22 January 2027'),
        WindowSummary: expect.stringContaining('It opens on'),
      });
    });

    it('leaves out a student who joined afterwards and found it on their own page', async () => {
      await published();
      await sweep();
      ctx.clock.set('2027-01-20T15:00:00+01:00');
      const late = await student();
      const mine = await api().get('/api/v1/assessments/my-assignments').set(as(late)).expect(200);
      expect(mine.body.data.assignments).toHaveLength(1);
      expect(await sweep()).toMatchObject({ assigned: 0 });
      expect(await emailsTo(late)).toEqual([]);
    });

    it('is not sent to someone who switched session and assessment emails off', async () => {
      await prefer(ada, { email_enabled: false });
      await published();
      expect(await sweep()).toMatchObject({ assigned: 1 });
      expect(await emailsTo(ada)).toEqual([]);
      expect(await emailsTo(bola)).toEqual(['student-assessment-assigned']);
    });

    it('does not mail about an assessment published more than a day ago', async () => {
      await published();
      ctx.clock.set('2027-01-21T12:30:00+01:00');
      expect(await sweep()).toMatchObject({ assigned: 0 });
      expect(await emailsTo(ada)).toEqual([]);
    });
  });

  describe('closing soon', () => {
    it('reminds whoever has not finished, once, inside the reminder period only', async () => {
      const cara = await student();
      await prefer(cara, { reminder_emails: false });
      const distributionId = await published();
      await sits(bola, distributionId, 4);
      await sweep();

      // Four days out: too early.
      ctx.clock.set('2027-01-23T08:00:00.000Z');
      expect(await sweep()).toMatchObject({ reminder: 0 });

      ctx.clock.set('2027-01-25T07:00:00.000Z');
      expect(await sweep()).toMatchObject({ reminder: 1, failed: 0 });
      const email = await emailTo(ada, 'student-assessment-reminder');
      expect(email?.subject).toBe(`Reminder: ${TITLE} closes soon`);
      expect(email?.data).toMatchObject({
        Name: 'Kemi',
        AssessmentTitle: TITLE,
        ClosesAt: expect.stringContaining('27 January 2027'),
        TimeRemaining: '2 days',
        TimeAllowed: '30 minutes',
        AssessmentUrl: 'https://portal.test/student/assessments',
      });
      // Bola has finished; Cara switched reminders off but still got the "open" email.
      expect(await emailsTo(bola)).not.toContain('student-assessment-reminder');
      expect(await emailsTo(cara)).toEqual(['student-assessment-assigned']);

      ctx.clock.set('2027-01-26T07:00:00.000Z');
      expect(await sweep()).toMatchObject({ reminder: 0 });

      // A new closing time is a new deadline: reminded again when that one is near.
      await api()
        .put(`/api/v1/assessments/distributions/${distributionId}`)
        .set(as(admin))
        .send({ available_until: '2027-02-10T08:00:00.000Z' })
        .expect(200);
      expect(await sweep()).toMatchObject({ reminder: 0 });
      ctx.clock.set('2027-02-08T08:00:00.000Z');
      expect(await sweep()).toMatchObject({ reminder: 1 });
      expect(
        (await emailsTo(ada)).filter((key) => key === 'student-assessment-reminder'),
      ).toHaveLength(2);
    });

    it('sends none when the whole window is shorter than the reminder period', async () => {
      await published({ available_until: '2027-01-22T08:00:00.000Z' });
      await sweep();
      ctx.clock.set('2027-01-21T12:00:00.000Z');
      expect(await sweep()).toMatchObject({ reminder: 0 });
      expect(await emailsTo(ada)).toEqual(['student-assessment-assigned']);
    });
  });

  describe('closed unattempted', () => {
    it('tells students who never started, once, and nobody who sat it', async () => {
      const distributionId = await published();
      await sits(bola, distributionId, 2);
      await sweep();

      ctx.clock.set('2027-01-27T08:30:00.000Z');
      expect(await sweep()).toMatchObject({ expired: 1, failed: 0 });
      const email = await emailTo(ada, 'student-assessment-expired');
      expect(email?.subject).toBe(`Assessment closed: ${TITLE}`);
      expect(email?.data).toMatchObject({
        Name: 'Kemi',
        AssessmentTitle: TITLE,
        ClosedAt: expect.stringContaining('27 January 2027'),
      });
      expect(await emailsTo(bola)).not.toContain('student-assessment-expired');

      // Closing it by hand afterwards is not a second closing.
      await api()
        .post(`/api/v1/assessments/distributions/${distributionId}/close`)
        .set(as(admin))
        .expect(200);
      ctx.clock.set('2027-01-27T09:00:00.000Z');
      expect(await sweep()).toMatchObject({ expired: 0 });
    });

    it('names the day it was closed by hand, and respects the switch', async () => {
      await prefer(bola, { email_enabled: false });
      const distributionId = await published();
      await sweep();
      ctx.clock.set('2027-01-22T10:00:00.000Z');
      await api()
        .post(`/api/v1/assessments/distributions/${distributionId}/close`)
        .set(as(admin))
        .expect(200);
      expect(await sweep()).toMatchObject({ expired: 1 });
      expect((await emailTo(ada, 'student-assessment-expired'))?.data).toMatchObject({
        ClosedAt: expect.stringContaining('22 January 2027'),
      });
      expect(await emailsTo(bola)).toEqual([]);
    });

    it('says nothing about an assessment that closed more than a day ago', async () => {
      await published();
      await sweep();
      ctx.clock.set('2027-01-29T08:00:00.000Z');
      expect(await sweep()).toMatchObject({ expired: 0 });
    });
  });

  describe('marked', () => {
    it('sends the score once, to those who want results by email', async () => {
      await prefer(ada, { result_emails: false });
      const distributionId = await published({ max_attempts: 2 });
      await sits(bola, distributionId, 3);
      await sits(ada, distributionId, 1);

      expect(await sweep()).toMatchObject({ graded: 1, failed: 0 });
      const email = await emailTo(bola, 'student-assessment-graded');
      expect(email?.subject).toBe(`Your result: ${TITLE}`);
      expect(email?.data).toMatchObject({
        Name: 'Kemi',
        AssessmentTitle: TITLE,
        AssessmentScore: '3 / 4',
        AssessmentPercentage: '75%',
        AssessmentGrade: 'Pass (50% required)',
        AttemptsNote: expect.stringContaining('You have 1 attempt left'),
        ResultsUrl: 'https://portal.test/student/assessments',
      });
      expect(await emailsTo(ada)).not.toContain('student-assessment-graded');

      ctx.clock.set('2027-01-20T12:05:00+01:00');
      expect(await sweep()).toMatchObject({ graded: 0 });
    });

    it('says when no attempts are left', async () => {
      const distributionId = await published();
      await sits(ada, distributionId, 1);
      await sweep();
      expect((await emailTo(ada, 'student-assessment-graded'))?.data).toMatchObject({
        AssessmentScore: '1 / 4',
        AssessmentGrade: 'Not passed (50% required)',
        AttemptsNote: 'You have no attempts left on this assessment.',
      });
    });
  });
});
