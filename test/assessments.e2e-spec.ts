import request from 'supertest';
import {
  ApplicationStatus,
  CohortStatus,
  Role,
  StudentStatus,
  TrackStatus,
} from '../src/generated/prisma/enums';
import { AssessmentGenerationService } from '../src/modules/assessments/assessment-generation.service';
import {
  GenerationError,
  QuestionGenerator,
} from '../src/modules/assessments/generator/question-generator';
import { SessionsService } from '../src/modules/assessments/sessions.service';
import { StudentAssessmentNotices } from '../src/modules/notifications/student-assessment-notices.service';
import {
  auth,
  createTestApp,
  createUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

const NOW = '2027-01-20T12:00:00+01:00';
const OPENS = '2027-01-19T08:00:00.000Z';
const CLOSES = '2027-01-27T08:00:00.000Z';
const MINUTE = 60_000;

/** The fake generator's answer key: question n has option `(n - 1) % 4` as its right answer. */
const rightAnswer = (n: number) => `Option ${'ABCD'[(n - 1) % 4]}${n}`;
const wrongAnswer = (n: number) => `Option ${'ABCD'[n % 4]}${n}`;
/** Answers with the first `correct` of `total` questions right and the rest wrong. */
const answers = (total: number, correct: number) =>
  Object.fromEntries(
    Array.from({ length: total }, (_, i) => [
      `q${i + 1}`,
      i < correct ? rightAnswer(i + 1) : wrongAnswer(i + 1),
    ]),
  );

describe('Assessments', () => {
  let ctx: TestContext;
  let admin: TestUser;
  let cohortId: string;
  let trackId: string;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    jest.restoreAllMocks();
    ctx.clock.set(NOW);
    await resetState(ctx);
    admin = await createUser(ctx, Role.ADMIN);
    const track = await ctx.prisma.track.create({
      data: {
        name: 'Cybersecurity',
        description: 'x',
        status: TrackStatus.ACTIVE,
        syllabus: [{ title: 'Networks', description: 'x' }],
      },
    });
    trackId = track.id;
    const cohort = await ctx.prisma.cohort.create({
      data: {
        name: 'Cohort 7',
        description: 'x',
        startDate: new Date('2027-03-01'),
        endDate: new Date('2027-09-01'),
        maxStudents: 30,
        status: CohortStatus.ACTIVE,
        tracks: { create: { trackId } },
      },
    });
    cohortId = cohort.id;
  });

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);

  const generateBody = (overrides: Record<string, unknown> = {}) => ({
    course_type: 'cybersecurity',
    difficulty: 'beginner',
    question_type: 'multiple_choice',
    num_questions: 4,
    candidate_level: 'string',
    focus_areas: ['string'],
    variant: 'track',
    // An entry test is for one track and sized by its two sections.
    ...(overrides.variant === 'application'
      ? { track_id: trackId, knowledge_questions: 2, aptitude_questions: 2 }
      : {}),
    ...overrides,
  });

  /** Asks for an assessment and runs the worker's job for it. */
  async function generated(overrides: Record<string, unknown> = {}): Promise<string> {
    const res = await api()
      .post('/api/v1/assessments/generate')
      .set(as(admin))
      .send(generateBody(overrides))
      .expect(202);
    const taskId = res.body.data.task_id as string;
    await ctx.app.get(AssessmentGenerationService).run(taskId, true);
    const task = await api().get(`/api/v1/assessments/task/${taskId}`).expect(200);
    expect(task.body.data.status).toBe('COMPLETED');
    return task.body.data.result.assessment_id as string;
  }

  const distributionBody = (assessmentId: string, overrides: Record<string, unknown> = {}) => ({
    assessment_id: assessmentId,
    title: 'Cybersecurity Application Assessment - Cohort 7',
    description: 'Entry test',
    target_type: 'GROUP',
    cohort_id: cohortId,
    track_id: trackId,
    available_from: OPENS,
    available_until: CLOSES,
    max_attempts: 1,
    passing_score: 50,
    time_limit_minutes: 30,
    is_proctored: true,
    ...overrides,
  });

  async function published(
    assessmentId: string,
    overrides: Record<string, unknown> = {},
  ): Promise<string> {
    const created = await api()
      .post('/api/v1/assessments/distributions')
      .set(as(admin))
      .send(distributionBody(assessmentId, overrides))
      .expect(201);
    const id = created.body.data.distribution_id as string;
    await api().post(`/api/v1/assessments/distributions/${id}/publish`).set(as(admin)).expect(200);
    return id;
  }

  async function student(email?: string, status?: StudentStatus): Promise<TestUser> {
    const user = await createUser(ctx, Role.STUDENT, email);
    await ctx.prisma.student.update({
      where: { userId: user.id },
      data: { cohortId, trackId, ...(status ? { status } : {}) },
    });
    return user;
  }

  async function application(status: ApplicationStatus = ApplicationStatus.ASSESSMENT_SCHEDULED) {
    return ctx.prisma.application.create({
      data: {
        applicantEmail: 'ada@example.com',
        firstName: 'Ada',
        lastName: 'Obi',
        status,
        cohortId,
        trackId,
      },
    });
  }

  describe('generating', () => {
    it('queues the request, writes the questions in the worker and keeps answers for staff', async () => {
      const assessmentId = await generated();

      const staffView = await api()
        .get(`/api/v1/assessments/${assessmentId}`)
        .set(as(admin))
        .expect(200);
      expect(staffView.body.data).toMatchObject({
        assessment_id: assessmentId,
        status: 'READY',
        course_type: 'cybersecurity',
        variant: 'track',
        total_questions: 4,
        num_questions: 4,
        // The create form's "string" placeholders are not kept.
        candidate_level: null,
        focus_areas: [],
        has_score: false,
        attempt_count: 0,
      });
      expect(Object.keys(staffView.body.data.questions)).toEqual(['q1', 'q2', 'q3', 'q4']);
      expect(staffView.body.data.questions.q2).toMatchObject({
        id: 'q2',
        type: 'multiple_choice',
        correct_answer: rightAnswer(2),
      });

      // Anyone else gets the outline only: no questions, so no answers either.
      const publicView = await api().get(`/api/v1/assessments/${assessmentId}`).expect(200);
      expect(publicView.body.data.total_questions).toBe(4);
      expect(publicView.body.data.questions).toEqual({});
      expect(JSON.stringify(publicView.body)).not.toContain('correct_answer');

      const list = await api().get('/api/v1/assessments?search=cyber').set(as(admin)).expect(200);
      expect(list.body.data).toMatchObject({ total: 1, page: 1, page_size: 20, has_next: false });
      expect(list.body.data.assessments[0].questions).toEqual({});
    });

    it('is for staff only and checks what is asked for', async () => {
      const learner = await student();
      await api().post('/api/v1/assessments/generate').send(generateBody()).expect(401);
      await api()
        .post('/api/v1/assessments/generate')
        .set(as(learner))
        .send(generateBody())
        .expect(403);
      await api().get('/api/v1/assessments').set(as(learner)).expect(403);

      const tooMany = await api()
        .post('/api/v1/assessments/generate')
        .set(as(admin))
        .send(generateBody({ num_questions: 101 }));
      expect(tooMany.status).toBe(400);
      const noCohort = await api()
        .post('/api/v1/assessments/generate')
        .set(as(admin))
        .send(generateBody({ cohort_id: '0190a000-0000-7000-8000-000000000000' }));
      expect(noCohort.status).toBe(400);
      expect(noCohort.body.field).toBe('cohort_id');
    });

    it('writes an entry test in two sections of the sizes asked for', async () => {
      const spy = jest.spyOn(ctx.app.get(QuestionGenerator), 'generate');
      const assessmentId = await generated({
        variant: 'application',
        cohort_id: cohortId,
        knowledge_questions: 3,
        aptitude_questions: 2,
      });
      expect(spy.mock.calls.map(([spec]) => [spec.section, spec.numQuestions])).toEqual([
        ['track_knowledge', 3],
        ['aptitude', 2],
      ]);
      const view = await api()
        .get(`/api/v1/assessments/${assessmentId}`)
        .set(as(admin))
        .expect(200);
      expect(view.body.data).toMatchObject({
        num_questions: 5,
        knowledge_questions: 3,
        aptitude_questions: 2,
      });
      const written = Object.values<{ section: string }>(view.body.data.questions);
      expect(written.map((q) => q.section)).toEqual([
        ...Array<string>(3).fill('track_knowledge'),
        ...Array<string>(2).fill('aptitude'),
      ]);

      // Shuffled, the sections still come one after the other, and the taker is told which is which.
      const distributionId = await published(assessmentId, { shuffle_questions: true });
      const applicant = await application();
      const start = await api()
        .post('/api/v1/assessments/sessions/start')
        .send({
          distribution_id: distributionId,
          application_id: applicant.id,
          applicant_email: 'ada@example.com',
        })
        .expect(200);
      const order = start.body.data.question_order as string[];
      expect([...order].sort()).toEqual(['q1', 'q2', 'q3', 'q4', 'q5']);
      const taken = start.body.data.questions as Record<string, { section: string }>;
      expect(order.map((key) => taken[key].section)).toEqual(written.map((q) => q.section));
    });

    it('refuses an entry test without a track or with an empty section', async () => {
      for (const [overrides, field] of [
        [{ track_id: undefined }, 'track_id'],
        [{ knowledge_questions: 0 }, 'knowledge_questions'],
        [{ aptitude_questions: undefined }, 'aptitude_questions'],
        [{ aptitude_questions: 51 }, 'aptitude_questions'],
        [{ topics: ['Networks'] }, 'topics'],
      ] as const) {
        const res = await api()
          .post('/api/v1/assessments/generate')
          .set(as(admin))
          .send(generateBody({ variant: 'application', ...overrides }));
        expect([res.status, res.body.field]).toEqual([400, field]);
      }
    });

    it('draws a track test from the topics chosen, or from all of them', async () => {
      await ctx.prisma.track.update({
        where: { id: trackId },
        data: {
          syllabus: ['Networks', 'Cryptography', 'Forensics'].map((title) => ({
            title,
            description: 'x',
          })),
        },
      });
      const ask = { cohort_id: cohortId, track_id: trackId, focus_areas: undefined };
      const topicsOf = async (id: string) => {
        const res = await api().get(`/api/v1/assessments/${id}`).set(as(admin)).expect(200);
        const questions = Object.values<{ topic: string }>(res.body.data.questions);
        return [...new Set(questions.map((q) => q.topic))].sort();
      };
      const some = await generated({ ...ask, topics: ['networks', 'Forensics'] });
      expect(await topicsOf(some)).toEqual(['Forensics', 'Networks']);
      expect(await topicsOf(await generated(ask))).toEqual([
        'Cryptography',
        'Forensics',
        'Networks',
      ]);

      const other = await ctx.prisma.track.create({
        data: { name: 'Cloud', description: 'x', syllabus: [] },
      });
      for (const [overrides, field] of [
        [{ topics: ['Cooking'] }, 'topics'],
        [{ topics: [] }, 'topics'],
        [{ topics: ['Networks', 'Forensics'], num_questions: 1 }, 'num_questions'],
        // Not one of this cohort's tracks.
        [{ track_id: other.id }, 'track_id'],
      ] as const) {
        const res = await api()
          .post('/api/v1/assessments/generate')
          .set(as(admin))
          .send(generateBody({ ...ask, ...overrides }));
        expect([res.status, res.body.field]).toEqual([400, field]);
      }
    });

    it('retries a passing failure and records a lasting one', async () => {
      const generator = ctx.app.get(QuestionGenerator);
      const runner = ctx.app.get(AssessmentGenerationService);
      const res = await api()
        .post('/api/v1/assessments/generate')
        .set(as(admin))
        .send(generateBody())
        .expect(202);
      const taskId = res.body.data.task_id as string;
      expect(res.body.data.status).toBe('PENDING');

      jest.spyOn(generator, 'generate').mockRejectedValueOnce(new GenerationError('Busy', true));
      await expect(runner.run(taskId, false)).rejects.toThrow('Busy');
      const waiting = await api().get(`/api/v1/assessments/task/${taskId}`).expect(200);
      expect(waiting.body.data.status).toBe('PROCESSING');

      jest
        .spyOn(generator, 'generate')
        .mockRejectedValueOnce(new GenerationError('The model declined.', false));
      await expect(runner.run(taskId, false)).resolves.toBe('failed');
      const failed = await api().get(`/api/v1/assessments/task/${taskId}`).expect(200);
      expect(failed.body.data).toMatchObject({ status: 'FAILED', error: 'The model declined.' });

      const assessment = await ctx.prisma.assessment.findFirstOrThrow();
      expect(assessment.status).toBe('FAILED');
      // A failed assessment has no questions, so it cannot be handed out.
      const blocked = await api()
        .post('/api/v1/assessments/distributions')
        .set(as(admin))
        .send(distributionBody(assessment.id));
      expect(blocked.status).toBe(422);
      expect(blocked.body.code).toBe('ASSESSMENT_NOT_READY');

      // It can be tried again, by staff who can see it, once at a time.
      const retry = (who: TestUser) =>
        api().post(`/api/v1/assessments/${assessment.id}/retry`).set(as(who));
      expect((await retry(await student())).status).toBe(403);
      const again = await retry(admin).expect(202);
      const secondTask = again.body.data.task_id as string;
      expect(secondTask).not.toBe(taskId);
      expect((await retry(admin)).status).toBe(409);
      await expect(runner.run(secondTask, true)).resolves.toBe('done');
      const ready = await ctx.prisma.assessment.findUniqueOrThrow({ where: { id: assessment.id } });
      expect(ready).toMatchObject({ status: 'READY', failureReason: null });
      expect((await retry(admin)).status).toBe(409);
    });
  });

  describe('distributions', () => {
    it('creates a draft, publishes it to the cohort and closes it', async () => {
      const assessmentId = await generated();
      const learner = await student();
      const created = await api()
        .post('/api/v1/assessments/distributions')
        .set(as(admin))
        .send(distributionBody(assessmentId))
        .expect(201);
      const id = created.body.data.distribution_id as string;
      expect(created.body.data).toMatchObject({
        status: 'DRAFT',
        cohort_name: 'Cohort 7',
        track_name: 'Cybersecurity',
        total_assignments: 0,
        passing_score: 50,
        time_limit_minutes: 30,
        is_proctored: true,
      });

      // A draft is invisible to anyone but staff.
      await api().get(`/api/v1/assessments/distributions/${id}`).expect(404);
      const hidden = await api().get(`/api/v1/assessments/distributions?cohortId=${cohortId}`);
      expect(hidden.body.data.distributions).toEqual([]);
      const unscoped = await api().get('/api/v1/assessments/distributions');
      expect(unscoped.status).toBe(400);

      const publish = await api()
        .post(`/api/v1/assessments/distributions/${id}/publish`)
        .set(as(admin))
        .expect(200);
      expect(publish.body.data).toMatchObject({ distribution_id: id, status: 'ACTIVE' });
      const task = await api().get(`/api/v1/assessments/task/${publish.body.data.task_id}`);
      expect(task.body.data).toMatchObject({
        status: 'COMPLETED',
        result: { assignments_created: 1 },
      });

      const open = await api().get(`/api/v1/assessments/distributions?cohortId=${cohortId}`);
      expect(open.body.data.distributions).toHaveLength(1);
      expect(open.body.data.distributions[0]).toMatchObject({
        status: 'ACTIVE',
        total_assignments: 0,
      });

      const assignments = await api()
        .get(`/api/v1/assessments/distributions/${id}/assignments`)
        .set(as(admin))
        .expect(200);
      expect(assignments.body.data.assignments).toHaveLength(1);
      expect(assignments.body.data.assignments[0]).toMatchObject({
        user_id: learner.id,
        user_email: learner.email,
        status: 'ASSIGNED',
        attempts_used: 0,
        max_attempts: 1,
      });

      const updated = await api()
        .put(`/api/v1/assessments/distributions/${id}`)
        .set(as(admin))
        .send({ max_attempts: 2, shuffle_questions: true })
        .expect(200);
      expect(updated.body.data).toMatchObject({ max_attempts: 2, shuffle_questions: true });

      const closed = await api()
        .post(`/api/v1/assessments/distributions/${id}/close`)
        .set(as(admin))
        .expect(200);
      expect(closed.body.data.status).toBe('CLOSED');
      await api()
        .put(`/api/v1/assessments/distributions/${id}`)
        .set(as(admin))
        .send({ title: 'Later' })
        .expect(409);
      const start = await api()
        .post('/api/v1/assessments/sessions/start')
        .set(as(learner))
        .send({ distribution_id: id });
      expect(start.status).toBe(409);
      expect(start.body.code).toBe('ASSESSMENT_UNAVAILABLE');
    });

    it('does not hand an entry test to the students already in the cohort', async () => {
      const assessmentId = await generated({ variant: 'application' });
      const learner = await student();
      const created = await api()
        .post('/api/v1/assessments/distributions')
        .set(as(admin))
        .send(distributionBody(assessmentId))
        .expect(201);
      const publish = await api()
        .post(`/api/v1/assessments/distributions/${created.body.data.distribution_id}/publish`)
        .set(as(admin))
        .expect(200);
      const task = await api().get(`/api/v1/assessments/task/${publish.body.data.task_id}`);
      expect(task.body.data.result.assignments_created).toBe(0);
      const mine = await api().get('/api/v1/assessments/my-assignments').set(as(learner));
      expect(mine.body.data.assignments).toEqual([]);
    });

    it('pages every list by limit as well as page_size', async () => {
      const assessmentId = await generated();
      await generated();
      await student('a@example.com');
      await student('b@example.com');
      await student('c@example.com');
      const distributionId = await published(assessmentId);
      const learner = await student('d@example.com');
      const base = '/api/v1/assessments';
      const lists: [string, TestUser, number][] = [
        [base, admin, 2],
        [`${base}/distributions`, admin, 1],
        [`${base}/distributions/${distributionId}/assignments`, admin, 3],
        [`${base}/scores/all`, admin, 0],
        [`${base}/${assessmentId}/scores`, admin, 0],
        [`${base}/my-assignments`, learner, 1],
      ];
      for (const [path, caller, total] of lists) {
        const byLimit = await api().get(`${path}?limit=1`).set(as(caller)).expect(200);
        expect({ path, ...byLimit.body.data }).toMatchObject({ path, total, page_size: 1 });
        const bySize = await api().get(`${path}?page_size=2`).set(as(caller)).expect(200);
        expect(bySize.body.data.page_size).toBe(2);
        // page_size wins when both are sent; neither keeps the default; nonsense is refused.
        const both = await api().get(`${path}?limit=1&page_size=3`).set(as(caller)).expect(200);
        expect(both.body.data.page_size).toBe(3);
        expect((await api().get(path).set(as(caller)).expect(200)).body.data.page_size).toBe(20);
        await api().get(`${path}?limit=0`).set(as(caller)).expect(400);
        await api().get(`${path}?limit=many`).set(as(caller)).expect(400);
        await api().get(`${path}?limit=101`).set(as(caller)).expect(400);
      }
      const second = await api()
        .get(`${base}/distributions/${distributionId}/assignments?limit=3&page=2`)
        .set(as(admin))
        .expect(200);
      // Four by now: the late joiner was assigned when they opened their own list above.
      expect(second.body.data).toMatchObject({ page: 2, page_size: 3, total: 4, total_pages: 2 });
      expect(second.body.data.assignments).toHaveLength(1);
    });

    it('gives a cohort’s assessment to its enrolled students only', async () => {
      const assessmentId = await generated();
      const enrolled = await student('enrolled@example.com');
      const others = {
        withdrawn: await student('withdrawn@example.com', StudentStatus.WITHDRAWN),
        graduated: await student('graduated@example.com', StudentStatus.GRADUATED),
        verified: await student('verified@example.com', StudentStatus.ONBOARDING_ACCEPTED),
        onboarding: await student('onboarding@example.com', StudentStatus.ONBOARDING_SUBMITTED),
      };
      const distributionId = await published(assessmentId);

      // Publishing: one assignment, and the count staff see agrees.
      const rows = await ctx.prisma.assessmentAssignment.findMany({ where: { distributionId } });
      expect(rows.map((row) => row.email)).toEqual(['enrolled@example.com']);
      const shown = await api()
        .get(`/api/v1/assessments/distributions/${distributionId}`)
        .set(as(admin))
        .expect(200);
      expect(shown.body.data.total_assignments).toBe(1);

      for (const [status, user] of Object.entries(others)) {
        // Opening their page assigns nothing, and the id does not let them in either.
        const mine = await api().get('/api/v1/assessments/my-assignments').set(as(user));
        expect({ status, assignments: mine.body.data.assignments }).toEqual({
          status,
          assignments: [],
        });
        const start = await api()
          .post('/api/v1/assessments/sessions/start')
          .set(as(user))
          .send({ distribution_id: distributionId });
        expect({ status, code: start.status }).toEqual({ status, code: 403 });
      }
      expect(await ctx.prisma.assessmentAssignment.count({ where: { distributionId } })).toBe(1);

      // The emails follow the assignments: only the enrolled student hears it is open.
      await ctx.app.get(StudentAssessmentNotices).sweep();
      const mailed = await ctx.prisma.emailOutbox.findMany({
        where: { templateKey: { startsWith: 'student-assessment' } },
      });
      expect(mailed.map((row) => row.toEmail)).toEqual([enrolled.email]);

      // Someone enrolled later still finds it on their page.
      const late = await ctx.prisma.student.findUniqueOrThrow({
        where: { userId: others.verified.id },
      });
      await api()
        .patch(`/api/v1/students/${late.id}`)
        .set(as(admin))
        .send({ status: 'ENROLLED' })
        .expect(200);
      const now = await api()
        .get('/api/v1/assessments/my-assignments')
        .set(as(others.verified))
        .expect(200);
      expect(now.body.data.assignments).toHaveLength(1);
    });

    it('takes a cohort’s assessments back from a student who withdraws', async () => {
      const assessmentId = await generated();
      const idle = await student('idle@example.com');
      const busy = await student('busy@example.com');
      const stays = await student('stays@example.com');
      const distributionId = await published(assessmentId, { max_attempts: 2 });
      // A second one the busy student has already finished: history, and left alone.
      const doneId = await published(await generated(), { title: 'Finished earlier' });
      const sit = async (user: TestUser, id: string) =>
        (
          await api()
            .post('/api/v1/assessments/sessions/start')
            .set(as(user))
            .send({ distribution_id: id })
            .expect(200)
        ).body.data.session_id as string;
      await api()
        .post(`/api/v1/assessments/sessions/${await sit(busy, doneId)}/submit`)
        .set(as(busy))
        .send({ answers: answers(4, 4) })
        .expect(200);
      const open = await sit(busy, distributionId);
      await api()
        .put(`/api/v1/assessments/sessions/${open}/answers`)
        .set(as(busy))
        .send({ answers: { q1: rightAnswer(1) } })
        .expect(200);

      const withdraw = async (user: TestUser) => {
        const row = await ctx.prisma.student.findUniqueOrThrow({ where: { userId: user.id } });
        await api()
          .patch(`/api/v1/students/${row.id}`)
          .set(as(admin))
          .send({ status: 'WITHDRAWN' })
          .expect(200);
        return row.id;
      };
      const idleStudentId = await withdraw(idle);
      await withdraw(busy);

      const of = (user: TestUser) =>
        ctx.prisma.assessmentAssignment.findMany({
          where: { userId: user.id },
          orderBy: { distributionId: 'asc' },
          select: { distributionId: true, status: true, attemptsUsed: true },
        });
      // Never started: gone. Started: kept for the record and closed, the open attempt unmarked.
      expect(await of(idle)).toEqual([]);
      expect((await of(busy)).sort((a, b) => a.status.localeCompare(b.status))).toEqual([
        { distributionId: doneId, status: 'COMPLETED', attemptsUsed: 1 },
        { distributionId, status: 'EXPIRED', attemptsUsed: 1 },
      ]);
      expect(await of(stays)).toHaveLength(2);
      const attempt = await ctx.prisma.assessmentSession.findUniqueOrThrow({ where: { id: open } });
      expect(attempt.status).toBe('EXPIRED');
      expect(await ctx.prisma.assessmentScore.count({ where: { sessionId: open } })).toBe(0);
      const shown = await api()
        .get(`/api/v1/assessments/distributions/${distributionId}`)
        .set(as(admin))
        .expect(200);
      expect(shown.body.data.total_assignments).toBe(2);

      // They cannot carry on, although an attempt was left.
      const again = await api()
        .post('/api/v1/assessments/sessions/start')
        .set(as(busy))
        .send({ distribution_id: distributionId });
      expect(again.status).toBe(403);
      expect(again.body.message).toBe('This assessment is for students enrolled in its cohort.');
      // Their page still shows what they did.
      const history = await api()
        .get('/api/v1/assessments/my-assignments')
        .set(as(busy))
        .expect(200);
      expect(history.body.data.total).toBe(2);

      // Nothing reminds them, tells them it closed, or marks what they left: now or later.
      await ctx.prisma.emailOutbox.deleteMany({});
      ctx.clock.set('2027-01-26T09:00:00.000Z');
      await ctx.app.get(SessionsService).sweep();
      await ctx.app.get(StudentAssessmentNotices).sweep();
      ctx.clock.set('2027-01-27T09:00:00.000Z');
      await ctx.app.get(SessionsService).sweep();
      await ctx.app.get(StudentAssessmentNotices).sweep();
      const mailed = await ctx.prisma.emailOutbox.findMany({ select: { toEmail: true } });
      expect(mailed.length).toBeGreaterThan(0);
      expect([...new Set(mailed.map((row) => row.toEmail))]).toEqual([stays.email]);
      expect(await ctx.prisma.assessmentScore.count({ where: { sessionId: open } })).toBe(0);

      // Enrolled again while one is open: it is theirs again when they look.
      ctx.clock.set(NOW);
      await api()
        .patch(`/api/v1/students/${idleStudentId}`)
        .set(as(admin))
        .send({ status: 'ENROLLED' })
        .expect(200);
      const back = await api().get('/api/v1/assessments/my-assignments').set(as(idle)).expect(200);
      expect(back.body.data.assignments).toHaveLength(2);
    });

    it('repairs, in the worker, assignments held by people who are not enrolled', async () => {
      const assessmentId = await generated();
      const distributionId = await published(assessmentId);
      const entryTestId = await published(await generated({ variant: 'application' }));
      // As the old rule left them: assigned at publication whatever their status.
      const left = await student('left@example.com', StudentStatus.WITHDRAWN);
      const named = await student('named@example.com', StudentStatus.WITHDRAWN);
      const assign = (id: string, user: TestUser, n: number) =>
        ctx.prisma.assessmentAssignment.create({
          data: {
            id: `0190d000-0000-7000-8000-00000000000${n}`,
            distributionId: id,
            assessmentId,
            userId: user.id,
            email: user.email,
            name: 'x',
          },
        });
      await assign(distributionId, left, 1);
      await assign(entryTestId, left, 2);
      // Sent to one person by name: staff chose them, so the cohort rule does not apply.
      const individual = await api()
        .post('/api/v1/assessments/distributions')
        .set(as(admin))
        .send(
          distributionBody(assessmentId, {
            target_type: 'INDIVIDUAL',
            recipients: [{ email: named.email, name: 'Named' }],
          }),
        )
        .expect(201);
      await api()
        .post(`/api/v1/assessments/distributions/${individual.body.data.distribution_id}/publish`)
        .set(as(admin))
        .expect(200);

      expect(await ctx.app.get(SessionsService).sweep()).toBe(1);
      const kept = await ctx.prisma.assessmentAssignment.findMany({
        select: { distributionId: true },
      });
      expect(kept.map((row) => row.distributionId).sort()).toEqual(
        [entryTestId, individual.body.data.distribution_id as string].sort(),
      );
      expect(await ctx.app.get(SessionsService).sweep()).toBe(0);
      await api()
        .post('/api/v1/assessments/sessions/start')
        .set(as(named))
        .send({ distribution_id: individual.body.data.distribution_id })
        .expect(200);
    });

    it('rejects a window that ends before it starts and a track outside the cohort', async () => {
      const assessmentId = await generated();
      const backwards = await api()
        .post('/api/v1/assessments/distributions')
        .set(as(admin))
        .send(distributionBody(assessmentId, { available_until: OPENS }));
      expect(backwards.status).toBe(400);
      expect(backwards.body.field).toBe('available_until');

      const other = await ctx.prisma.track.create({
        data: { name: 'Cloud', description: 'x', syllabus: [] },
      });
      const wrongTrack = await api()
        .post('/api/v1/assessments/distributions')
        .set(as(admin))
        .send(distributionBody(assessmentId, { track_id: other.id }));
      expect(wrongTrack.status).toBe(400);
      expect(wrongTrack.body.field).toBe('track_id');
    });
  });

  describe('a student taking an assessment', () => {
    it('gives one of their own assignments by id, and not someone else’s', async () => {
      const assessmentId = await generated();
      const learner = await student();
      const other = await student();
      const distributionId = await published(assessmentId);

      const mine = await api()
        .get('/api/v1/assessments/my-assignments')
        .set(as(learner))
        .expect(200);
      const row = mine.body.data.assignments[0];
      const one = await api()
        .get(`/api/v1/assessments/my-assignments/${row.assignment_id}`)
        .set(as(learner))
        .expect(200);
      // The same row the list gives.
      expect(one.body.data).toEqual(row);
      expect(one.body.data).toMatchObject({
        distribution_id: distributionId,
        assessment_id: assessmentId,
        status: 'ASSIGNED',
        passing_score: 50,
      });

      // Someone else's, one that does not exist and a signed-out caller.
      const theirs = await api()
        .get(`/api/v1/assessments/my-assignments/${row.assignment_id}`)
        .set(as(other));
      expect(theirs.status).toBe(404);
      // Staff have no back door here either: it is the caller's own assignments only.
      await api()
        .get(`/api/v1/assessments/my-assignments/${row.assignment_id}`)
        .set(as(admin))
        .expect(404);
      await api()
        .get('/api/v1/assessments/my-assignments/0190a000-0000-7000-8000-000000000000')
        .set(as(learner))
        .expect(404);
      await api().get('/api/v1/assessments/my-assignments/not-an-id').set(as(learner)).expect(400);
      await api().get(`/api/v1/assessments/my-assignments/${row.assignment_id}`).expect(401);

      // The neighbouring routes still answer as themselves.
      await api().get('/api/v1/assessments/my-assignments').set(as(other)).expect(200);
      await api().get(`/api/v1/assessments/${assessmentId}`).set(as(admin)).expect(200);
      await api().get(`/api/v1/assessments/${assessmentId}/scores`).set(as(admin)).expect(200);
    });

    it('shows results by distribution, with search, filters and sorting', async () => {
      const assessmentId = await generated();
      const people = await Promise.all([student('ada@example.com'), student('ben@example.com')]);
      const first = await published(assessmentId, { title: 'First sitting' });
      const second = await published(assessmentId, { title: 'Second sitting' });
      await published(assessmentId, { title: 'Nobody sat this' });
      const sit = async (who: TestUser, distribution_id: string, correct: number) => {
        const start = await api()
          .post('/api/v1/assessments/sessions/start')
          .set(as(who))
          .send({ distribution_id })
          .expect(200);
        await api()
          .post(`/api/v1/assessments/sessions/${start.body.data.session_id}/submit`)
          .set(as(who))
          .send({ answers: answers(4, correct) })
          .expect(200);
      };
      await sit(people[0], first, 4);
      await sit(people[1], first, 1);
      ctx.clock.advance(MINUTE);
      await sit(people[0], second, 2);

      const results = (query = '', who = admin) =>
        api().get(`/api/v1/assessments/results${query}`).set(as(who));
      const titles = async (query: string) =>
        ((await results(query).expect(200)).body.data as { title: string }[]).map((r) => r.title);

      const all = await results().expect(200);
      expect(all.body.data).toHaveLength(2);
      expect(all.body.data[1]).toMatchObject({
        id: first,
        title: 'First sitting',
        assessment: { id: assessmentId },
        cohort: { id: cohortId },
        assigned: 2,
        taken: 2,
        passed: 1,
        average: 62.5,
        passRate: 50,
      });
      expect(all.body.summary).toEqual({ taken: 3, average: 58.33, passRate: 66.67 });
      expect(await titles('?sort=average&order=desc')).toEqual(['First sitting', 'Second sitting']);
      expect(await titles('?sort=passRate')).toEqual(['First sitting', 'Second sitting']);
      expect(await titles('?sort=title&order=desc')).toEqual(['Second sitting', 'First sitting']);
      expect(await titles('?search=second')).toEqual(['Second sitting']);
      expect(await titles(`?trackId=${trackId}&status=CLOSED`)).toEqual([]);
      expect(await titles('?limit=1&page=2')).toEqual(['First sitting']);
      await results('?sort=secret').expect(400);

      const names = async (query: string) =>
        ((await results(`/${first}${query}`).expect(200)).body.data as { email: string }[]).map(
          (r) => r.email,
        );
      expect(await names('?sort=score')).toEqual(['ben@example.com', 'ada@example.com']);
      expect(await names('?passed=false')).toEqual(['ben@example.com']);
      expect(await names('?search=ada')).toEqual(['ada@example.com']);

      // Someone who does not teach the track sees none of it.
      const outsider = await createUser(ctx, Role.TRAINER);
      expect((await results('', outsider).expect(200)).body.data).toEqual([]);
      await results(`/${first}`, outsider).expect(404);
      await results('', people[0]).expect(403);
    });

    it('marks several options and typed answers against a fixed key', async () => {
      // One of each type, in the order the sample generator goes through them.
      const assessmentId = await generated({ question_type: 'mixed' });
      const learner = await student();
      const distributionId = await published(assessmentId);
      const start = await api()
        .post('/api/v1/assessments/sessions/start')
        .set(as(learner))
        .send({ distribution_id: distributionId })
        .expect(200);
      const { session_id: sessionId, questions } = start.body.data;
      expect(
        ['q1', 'q2', 'q3', 'q4'].map(
          (key) => (questions as Record<string, { type: string }>)[key].type,
        ),
      ).toEqual(['multiple_choice', 'multiple_selection', 'true_false', 'short_answer']);
      expect(questions.q4.options).toEqual([]);
      // Neither the key nor an accepted answer reaches the taker.
      expect(JSON.stringify(start.body)).not.toMatch(/correct_answer|Answer 4|Reply 4/);

      const save = (answers: object) =>
        api()
          .put(`/api/v1/assessments/sessions/${sessionId}/answers`)
          .set(as(learner))
          .send({ answers });
      await save({ q2: ['Option A2', 7] }).expect(400);
      await save({ q2: Array.from({ length: 21 }, () => 'x') }).expect(400);
      await save({ q2: ['Option A2'], q4: 'first try' }).expect(200);
      await api()
        .post(`/api/v1/assessments/sessions/${sessionId}/submit`)
        .set(as(learner))
        .send({ answers: { q1: [], q2: ['Option C2', 'Option A2'], q3: false, q4: ' reply  4. ' } })
        .expect(200);

      const detail = await api()
        .get(`/api/v1/assessments/${assessmentId}`)
        .set(as(admin))
        .expect(200);
      expect(detail.body.data.scores[0]).toMatchObject({
        correct_answers: 3,
        detailed_results: {
          q1: { user_answer: null, is_correct: false },
          q2: {
            user_answer: ['Option A2', 'Option C2'],
            correct_answers: ['Option A2', 'Option C2'],
            is_correct: true,
          },
          q3: { user_answer: 'False', is_correct: true },
          q4: {
            user_answer: 'reply  4.',
            correct_answers: ['Answer 4', 'Reply 4'],
            is_correct: true,
          },
        },
      });
    });

    it('starts, saves, resumes, submits and is marked', async () => {
      const assessmentId = await generated();
      const learner = await student();
      const distributionId = await published(assessmentId);

      const mine = await api()
        .get('/api/v1/assessments/my-assignments')
        .set(as(learner))
        .expect(200);
      expect(mine.body.data.assignments).toHaveLength(1);
      const assignment = mine.body.data.assignments[0];
      expect(assignment).toMatchObject({
        distribution_title: 'Cybersecurity Application Assessment - Cohort 7',
        status: 'ASSIGNED',
        total_questions: 4,
        time_limit_minutes: 30,
        max_attempts: 1,
      });

      const start = await api()
        .post('/api/v1/assessments/sessions/start')
        .set(as(learner))
        .send({ assignment_id: assignment.assignment_id })
        .expect(200);
      const session = start.body.data;
      expect(session).toMatchObject({
        assessment_id: assessmentId,
        status: 'STARTED',
        time_limit_minutes: 30,
        total_questions: 4,
        question_order: ['q1', 'q2', 'q3', 'q4'],
        is_proctored: true,
        answers: {},
      });
      expect(session.questions.q1.options).toHaveLength(4);
      // The taker never receives the answer key.
      expect(JSON.stringify(start.body)).not.toContain('correct_answer');
      expect(JSON.stringify(start.body)).not.toContain('explanation');

      await api()
        .put(`/api/v1/assessments/sessions/${session.session_id}/answers`)
        .set(as(learner))
        .send({ answers: { q1: rightAnswer(1) } })
        .expect(200);
      const unknown = await api()
        .put(`/api/v1/assessments/sessions/${session.session_id}/answers`)
        .set(as(learner))
        .send({ answers: { q99: 'x' } });
      expect(unknown.status).toBe(400);

      // Starting again picks up the same attempt, with what was saved.
      const resumed = await api()
        .post('/api/v1/assessments/sessions/start')
        .set(as(learner))
        .send({ distribution_id: distributionId })
        .expect(200);
      expect(resumed.body.data).toMatchObject({
        session_id: session.session_id,
        status: 'IN_PROGRESS',
        answers: { q1: rightAnswer(1) },
      });

      // Nobody else can reach a signed-in person's attempt.
      const other = await student();
      await api()
        .get(`/api/v1/assessments/sessions/${session.session_id}`)
        .set(as(other))
        .expect(404);
      await api()
        .post(`/api/v1/assessments/sessions/${session.session_id}/submit`)
        .send({ answers: {} })
        .expect(404);

      // Three of four right: a letter and the option text both count; q4 is wrong.
      const submit = await api()
        .post(`/api/v1/assessments/sessions/${session.session_id}/submit`)
        .set(as(learner))
        .send({ answers: { q2: 'B', q3: rightAnswer(3), q4: wrongAnswer(4) } })
        .expect(200);
      expect(submit.body.data).toMatchObject({
        session_id: session.session_id,
        status: 'COMPLETED',
      });

      const status = await api()
        .get(`/api/v1/assessments/sessions/${session.session_id}`)
        .set(as(learner))
        .expect(200);
      expect(status.body.data).toMatchObject({
        status: 'COMPLETED',
        score_percentage: 75,
        passed: true,
        user_id: learner.id,
      });

      const again = await api()
        .post('/api/v1/assessments/sessions/start')
        .set(as(learner))
        .send({ distribution_id: distributionId });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('ATTEMPTS_EXHAUSTED');

      const assignments = await api()
        .get(`/api/v1/assessments/distributions/${distributionId}/assignments`)
        .set(as(admin));
      expect(assignments.body.data.assignments[0]).toMatchObject({
        status: 'COMPLETED',
        attempts_used: 1,
        best_score: 75,
        latest_score: 75,
        passed: true,
        latest_session_id: session.session_id,
      });
      const distribution = await api()
        .get(`/api/v1/assessments/distributions/${distributionId}`)
        .set(as(admin));
      expect(distribution.body.data).toMatchObject({
        total_assignments: 1,
        completed_assignments: 1,
        average_score: 75,
      });

      const detail = await api().get(`/api/v1/assessments/${assessmentId}`).set(as(admin));
      expect(detail.body.data).toMatchObject({
        has_score: true,
        latest_score_percentage: 75,
        latest_score_passed: true,
        attempt_count: 1,
        best_score_percentage: 75,
      });
      expect(detail.body.data.scores[0].detailed_results.q4).toMatchObject({
        user_answer: wrongAnswer(4),
        is_correct: false,
        correct_answer: rightAnswer(4),
      });
    });

    it('assigns a student who joined the cohort after publication, and refuses outsiders', async () => {
      const assessmentId = await generated();
      const distributionId = await published(assessmentId);
      const late = await student();
      const mine = await api().get('/api/v1/assessments/my-assignments').set(as(late)).expect(200);
      expect(mine.body.data.assignments).toHaveLength(1);

      const outsider = await createUser(ctx, Role.STUDENT);
      const refused = await api()
        .post('/api/v1/assessments/sessions/start')
        .set(as(outsider))
        .send({ distribution_id: distributionId });
      expect(refused.status).toBe(403);
    });
  });

  describe('an applicant taking an assessment', () => {
    it('proves who they are once, then holds the session, and the application moves on', async () => {
      const assessmentId = await generated({ variant: 'application' });
      const distributionId = await published(assessmentId);
      const applicant = await application();
      const identity = { application_id: applicant.id, applicant_email: 'Ada@Example.com' };

      await api()
        .post('/api/v1/assessments/sessions/start')
        .send({ distribution_id: distributionId })
        .expect(401);
      await api()
        .post('/api/v1/assessments/sessions/start')
        .send({ distribution_id: distributionId, ...identity, applicant_email: 'eve@example.com' })
        .expect(404);

      const start = await api()
        .post('/api/v1/assessments/sessions/start')
        .send({ distribution_id: distributionId, ...identity })
        .expect(200);
      const sessionId = start.body.data.session_id as string;
      expect(JSON.stringify(start.body)).not.toContain('correct_answer');

      const submit = await api()
        .post('/api/v1/assessments/submit')
        .send({ session_id: sessionId, assessment_id: assessmentId, answers: answers(4, 1) })
        .expect(200);
      expect(submit.body.data).toMatchObject({ assessment_id: assessmentId, status: 'COMPLETED' });

      // A retry after a dropped connection gets the same answer and marks nothing twice.
      const retry = await api()
        .post('/api/v1/assessments/submit')
        .send({ session_id: sessionId, assessment_id: assessmentId, answers: answers(4, 4) })
        .expect(200);
      expect(retry.body.data.task_id).toBe(submit.body.data.task_id);
      expect(await ctx.prisma.assessmentScore.count()).toBe(1);

      const status = await api().get(`/api/v1/assessments/sessions/${sessionId}`).expect(200);
      expect(status.body.data).toMatchObject({
        status: 'COMPLETED',
        score_percentage: 25,
        passed: false,
        user_id: null,
      });
      const task = await api().get(`/api/v1/assessments/task/${submit.body.data.task_id}`);
      expect(task.body.data).toMatchObject({
        status: 'COMPLETED',
        result: { score_percentage: 25, passed: false },
      });

      const moved = await ctx.prisma.application.findUniqueOrThrow({ where: { id: applicant.id } });
      expect(moved.status).toBe(ApplicationStatus.ASSESSMENT_SUBMITTED);
      const assignment = await ctx.prisma.assessmentAssignment.findFirstOrThrow({
        where: { applicationId: applicant.id },
      });
      expect(assignment).toMatchObject({
        email: 'ada@example.com',
        name: 'Ada Obi',
        status: 'COMPLETED',
      });
    });

    it('is only for applications at the assessment stage, in the right cohort', async () => {
      const assessmentId = await generated({ variant: 'application' });
      const distributionId = await published(assessmentId);
      const early = await application(ApplicationStatus.PENDING);
      const notYet = await api().post('/api/v1/assessments/sessions/start').send({
        distribution_id: distributionId,
        application_id: early.id,
        applicant_email: 'ada@example.com',
      });
      expect(notYet.status).toBe(409);

      const elsewhere = await ctx.prisma.application.create({
        data: {
          applicantEmail: 'bola@example.com',
          firstName: 'Bola',
          lastName: 'Ade',
          status: ApplicationStatus.ASSESSMENT_SCHEDULED,
        },
      });
      const refused = await api().post('/api/v1/assessments/sessions/start').send({
        distribution_id: distributionId,
        application_id: elsewhere.id,
        applicant_email: 'bola@example.com',
      });
      expect(refused.status).toBe(403);
    });
  });

  describe('time', () => {
    it('does not open before the window', async () => {
      const assessmentId = await generated();
      const learner = await student();
      const distributionId = await published(assessmentId, {
        available_from: '2027-01-21T08:00:00.000Z',
      });
      const early = await api()
        .post('/api/v1/assessments/sessions/start')
        .set(as(learner))
        .send({ distribution_id: distributionId });
      expect(early.status).toBe(409);
      expect(early.body.message).toBe('This assessment is not open yet.');
    });

    it('takes a submission just after the deadline, refuses a late one and lets a second attempt start', async () => {
      const assessmentId = await generated();
      const learner = await student();
      const distributionId = await published(assessmentId, { max_attempts: 3 });
      const begin = () =>
        api()
          .post('/api/v1/assessments/sessions/start')
          .set(as(learner))
          .send({ distribution_id: distributionId });

      const first = (await begin().expect(200)).body.data;
      expect(new Date(first.expires_at).getTime() - new Date(first.started_at).getTime()).toBe(
        30 * MINUTE,
      );
      ctx.clock.advance(30 * MINUTE + 30_000);
      await api()
        .post(`/api/v1/assessments/sessions/${first.session_id}/submit`)
        .set(as(learner))
        .send({ answers: answers(4, 4) })
        .expect(200);

      const second = (await begin().expect(200)).body.data;
      expect(second.session_id).not.toBe(first.session_id);
      ctx.clock.advance(32 * MINUTE);
      const late = await api()
        .post(`/api/v1/assessments/sessions/${second.session_id}/submit`)
        .set(as(learner))
        .send({ answers: answers(4, 4) });
      expect(late.status).toBe(410);
      expect(late.body.code).toBe('SESSION_EXPIRED');
      const status = await api()
        .get(`/api/v1/assessments/sessions/${second.session_id}`)
        .set(as(learner));
      expect(status.body.data).toMatchObject({ status: 'EXPIRED', score_percentage: null });

      // The expired attempt counted, but one remains.
      const third = (await begin().expect(200)).body.data;
      expect(third.session_id).not.toBe(second.session_id);
      const row = await ctx.prisma.assessmentAssignment.findFirstOrThrow({
        where: { userId: learner.id },
      });
      expect(row).toMatchObject({ attemptsUsed: 3, bestScore: 100, status: 'STARTED' });
    });

    it('marks the answers saved in time when an attempt runs out unsubmitted', async () => {
      const assessmentId = await generated();
      const closed = await student('closed@example.com');
      const late = await student('late@example.com');
      const distributionId = await published(assessmentId, { max_attempts: 2 });
      const begin = async (user: TestUser) =>
        (
          await api()
            .post('/api/v1/assessments/sessions/start')
            .set(as(user))
            .send({ distribution_id: distributionId })
            .expect(200)
        ).body.data as { session_id: string; expires_at: string };
      const save = (user: TestUser, id: string, saved: Record<string, string>) =>
        api()
          .put(`/api/v1/assessments/sessions/${id}/answers`)
          .set(as(user))
          .send({ answers: saved })
          .expect(200);

      // Two right answers and one wrong saved, then the page is closed.
      const first = await begin(closed);
      await save(closed, first.session_id, { q1: rightAnswer(1), q2: rightAnswer(2) });
      await save(closed, first.session_id, { q3: wrongAnswer(3) });
      const other = await begin(late);
      await save(late, other.session_id, { q1: rightAnswer(1) });

      ctx.clock.advance(30 * MINUTE + 30_000);
      // Inside the minute of grace nothing is swept.
      expect(await ctx.app.get(SessionsService).sweep()).toBe(0);
      ctx.clock.advance(MINUTE);

      // A submission arriving now is too late to add answers: what was saved in time is marked.
      const tardy = await api()
        .post(`/api/v1/assessments/sessions/${other.session_id}/submit`)
        .set(as(late))
        .send({ answers: answers(4, 4) })
        .expect(200);
      expect(tardy.body.data).toMatchObject({
        status: 'COMPLETED',
        auto_submitted: true,
        message: 'Your time ran out. The answers you had saved were submitted and marked.',
      });
      const tardyScore = await ctx.prisma.assessmentScore.findUniqueOrThrow({
        where: { sessionId: other.session_id },
      });
      expect(tardyScore).toMatchObject({ correctAnswers: 1, scorePercentage: 25 });

      // The worker finds the closed page's attempt and marks it the same way, once.
      expect(await ctx.app.get(SessionsService).sweep()).toBe(1);
      expect(await ctx.app.get(SessionsService).sweep()).toBe(0);
      const status = await api()
        .get(`/api/v1/assessments/sessions/${first.session_id}`)
        .set(as(closed))
        .expect(200);
      expect(status.body.data).toMatchObject({
        status: 'COMPLETED',
        auto_submitted: true,
        score_percentage: 50,
        passed: true,
        // Dated at the deadline, not at the moment the worker noticed.
        completed_at: first.expires_at,
      });
      const assignment = await ctx.prisma.assessmentAssignment.findFirstOrThrow({
        where: { userId: closed.id },
      });
      expect(assignment).toMatchObject({
        status: 'COMPLETED',
        attemptsUsed: 1,
        bestScore: 50,
        latestScore: 50,
        passed: true,
      });
      const task = await ctx.prisma.assessmentTask.findFirstOrThrow({
        where: { sessionId: first.session_id, kind: 'SCORE' },
      });
      expect(task.result).toMatchObject({ auto_submitted: true, score_percentage: 50 });

      // Staff can tell these from attempts that were handed in.
      const handedIn = await begin(closed);
      ctx.clock.advance(MINUTE);
      const done = await api()
        .post(`/api/v1/assessments/sessions/${handedIn.session_id}/submit`)
        .set(as(closed))
        .send({ answers: answers(4, 4) })
        .expect(200);
      expect(done.body.data.auto_submitted).toBe(false);
      const scores = await api()
        .get(`/api/v1/assessments/${assessmentId}/scores?sort_order=asc`)
        .set(as(admin))
        .expect(200);
      expect(
        (scores.body.data.scores as { auto_submitted: boolean; score_percentage: number }[]).map(
          (score) => [score.score_percentage, score.auto_submitted],
        ),
      ).toEqual([
        [25, true],
        [50, true],
        [100, false],
      ]);
      const mine = await api()
        .get(`/api/v1/assessments/sessions/${handedIn.session_id}`)
        .set(as(closed))
        .expect(200);
      expect(mine.body.data.auto_submitted).toBe(false);
    });

    it('moves an applicant on when their entry test runs out with answers saved', async () => {
      const assessmentId = await generated({ variant: 'application' });
      const distributionId = await published(assessmentId);
      const applicant = await application();
      const start = await api()
        .post('/api/v1/assessments/sessions/start')
        .send({
          distribution_id: distributionId,
          application_id: applicant.id,
          applicant_email: 'ada@example.com',
        })
        .expect(200);
      const sessionId = start.body.data.session_id as string;
      await api()
        .put(`/api/v1/assessments/sessions/${sessionId}/answers`)
        .send({ answers: answers(4, 3) })
        .expect(200);
      ctx.clock.advance(40 * MINUTE);

      // Saving after the deadline is refused, and says what became of the attempt.
      const tooLate = await api()
        .put(`/api/v1/assessments/sessions/${sessionId}/answers`)
        .send({ answers: { q4: rightAnswer(4) } });
      expect(tooLate.status).toBe(410);
      expect(tooLate.body.message).toBe(
        'Your time for this attempt has run out. The answers you had saved were submitted.',
      );
      const score = await ctx.prisma.assessmentScore.findUniqueOrThrow({ where: { sessionId } });
      expect(score).toMatchObject({ correctAnswers: 3, scorePercentage: 75, passed: true });
      const moved = await ctx.prisma.application.findUniqueOrThrow({ where: { id: applicant.id } });
      expect(moved.status).toBe(ApplicationStatus.ASSESSMENT_SUBMITTED);
      const read = await api()
        .get(`/api/v1/applications/${applicant.id}`)
        .set({ 'X-Applicant-Email': 'ada@example.com' })
        .expect(200);
      expect(read.body.data.entryTest).toMatchObject({ state: 'submitted' });
    });

    it('cuts an attempt short at the end of the window, and the sweep tidies up', async () => {
      const assessmentId = await generated();
      const learner = await student();
      const idle = await student();
      const distributionId = await published(assessmentId, {
        available_until: '2027-01-20T11:10:00.000Z',
      });
      const start = await api()
        .post('/api/v1/assessments/sessions/start')
        .set(as(learner))
        .send({ distribution_id: distributionId })
        .expect(200);
      expect(start.body.data.expires_at).toBe('2027-01-20T11:10:00.000Z');

      ctx.clock.advance(15 * MINUTE);
      expect(await ctx.app.get(SessionsService).sweep()).toBe(2);
      const rows = await ctx.prisma.assessmentAssignment.findMany({
        where: { userId: { in: [learner.id, idle.id] } },
      });
      expect(rows.map((row) => row.status)).toEqual(['EXPIRED', 'EXPIRED']);
      const session = await ctx.prisma.assessmentSession.findFirstOrThrow();
      expect(session.status).toBe('EXPIRED');
    });
  });

  describe('what a trainer or tutor may reach', () => {
    const base = '/api/v1/assessments';
    let tutor: TestUser;
    let otherTrackId: string;

    beforeEach(async () => {
      otherTrackId = (
        await ctx.prisma.track.create({
          data: {
            name: 'Cloud',
            description: 'x',
            status: TrackStatus.ACTIVE,
            syllabus: [{ title: 'Compute', description: 'x' }],
          },
        })
      ).id;
      await ctx.prisma.cohortTrack.create({ data: { cohortId, trackId: otherTrackId } });
      // The tutor teaches Cybersecurity only.
      tutor = await createUser(ctx, Role.TUTOR);
      await ctx.prisma.tutor.create({
        data: { userId: tutor.id, tracks: { create: { trackId, role: 'Lead' } } },
      });
    });

    /** An assessment for a track, given to that track, with one student's marked attempt. */
    async function taken(track: string, email: string) {
      const assessmentId = await generated({ track_id: track });
      const distributionId = await published(assessmentId, { track_id: track, title: email });
      const learner = await createUser(ctx, Role.STUDENT, email);
      await ctx.prisma.student.update({
        where: { userId: learner.id },
        data: { cohortId, trackId: track },
      });
      const start = await api()
        .post(`${base}/sessions/start`)
        .set(as(learner))
        .send({ distribution_id: distributionId })
        .expect(200);
      const sessionId = start.body.data.session_id as string;
      await api()
        .post(`${base}/sessions/${sessionId}/submit`)
        .set(as(learner))
        .send({ answers: answers(4, 3) })
        .expect(200);
      return { assessmentId, distributionId, sessionId };
    }

    it('reads and changes only what is for a track they teach', async () => {
      const theirs = await taken(trackId, 'cyber@example.com');
      const other = await taken(otherTrackId, 'cloud@example.com');
      const otherDraft = (
        await api()
          .post(`${base}/distributions`)
          .set(as(admin))
          .send(distributionBody(other.assessmentId, { track_id: otherTrackId, title: 'Draft' }))
          .expect(201)
      ).body.data.distribution_id as string;
      // An entry test for the whole cohort, on no track: admins only.
      const entryAssessment = await generated({
        variant: 'application',
        track_id: otherTrackId,
      });
      const entryTest = await published(entryAssessment, { track_id: undefined });

      const reads = (of: typeof theirs) => [
        `${base}/${of.assessmentId}`,
        `${base}/${of.assessmentId}/scores`,
        `${base}/score/${of.assessmentId}`,
        `${base}/distributions/${of.distributionId}`,
        `${base}/distributions/${of.distributionId}/assignments`,
        `${base}/sessions/${of.sessionId}`,
        `${base}/sessions/${of.sessionId}/events`,
        `${base}/sessions/${of.sessionId}/summary`,
      ];
      for (const path of reads(theirs)) {
        const res = await api().get(path).set(as(tutor));
        expect({ path, status: res.status }).toEqual({ path, status: 200 });
      }
      for (const path of [
        ...reads(other),
        `${base}/${entryAssessment}`,
        `${base}/distributions/${entryTest}`,
        `${base}/distributions/${entryTest}/assignments`,
      ]) {
        const res = await api().get(path).set(as(tutor));
        expect({ path, status: res.status }).toEqual({ path, status: 404 });
        // Nothing of the answer key or the takers comes back with the refusal.
        expect(JSON.stringify(res.body)).not.toMatch(/correct_answer|cloud@example\.com/);
        expect((await api().get(path).set(as(admin))).status).toBe(200);
      }

      // The lists hold the same line, and their figures count only what is shown.
      const list = async (path: string, key: string, caller: TestUser) => {
        const res = await api().get(`${base}${path}`).set(as(caller)).expect(200);
        return res.body.data as Record<string, unknown> & { total: number };
      };
      const assessments = await list('', 'assessments', tutor);
      expect(assessments.total).toBe(1);
      expect(assessments.assessments).toMatchObject([
        { assessment_id: theirs.assessmentId, attempt_count: 1 },
      ]);
      expect((await list('', 'assessments', admin)).total).toBe(3);
      const distributions = await list('/distributions', 'distributions', tutor);
      expect(distributions.total).toBe(1);
      expect(distributions.distributions).toMatchObject([
        { distribution_id: theirs.distributionId },
      ]);
      expect((await list('/distributions', 'distributions', admin)).total).toBe(4);
      expect(
        (await list(`/distributions?cohortId=${cohortId}`, 'distributions', tutor)).total,
      ).toBe(1);
      const scores = await list('/scores/all', 'scores', tutor);
      expect(scores).toMatchObject({ total: 1, average_score: 75 });
      expect(scores.scores).toMatchObject([{ user_email: 'cyber@example.com' }]);
      expect((await list('/scores/all', 'scores', admin)).total).toBe(2);

      // They cannot change, open or close what is not theirs: as if it were not there.
      for (const [method, path, body] of [
        ['put', `${base}/distributions/${other.distributionId}`, { title: 'Mine now' }],
        ['put', `${base}/distributions/${otherDraft}`, { title: 'Mine now' }],
        ['post', `${base}/distributions/${otherDraft}/publish`, undefined],
        ['post', `${base}/distributions/${other.distributionId}/close`, undefined],
        ['post', `${base}/distributions/${entryTest}/close`, undefined],
      ] as const) {
        const res = await api()[method](path).set(as(tutor)).send(body);
        expect({ path, status: res.status }).toEqual({ path, status: 404 });
      }
      const untouched = await ctx.prisma.assessmentDistribution.findMany({
        where: { id: { in: [other.distributionId, otherDraft, entryTest] } },
        orderBy: { title: 'asc' },
        select: { title: true, status: true },
      });
      expect(untouched).toEqual([
        { title: 'Cybersecurity Application Assessment - Cohort 7', status: 'ACTIVE' },
        { title: 'Draft', status: 'DRAFT' },
        { title: 'cloud@example.com', status: 'ACTIVE' },
      ]);

      // Their own track's they can.
      await api()
        .put(`${base}/distributions/${theirs.distributionId}`)
        .set(as(tutor))
        .send({ title: 'Renamed' })
        .expect(200);
      const closed = await api()
        .post(`${base}/distributions/${theirs.distributionId}/close`)
        .set(as(tutor))
        .expect(200);
      expect(closed.body.data).toMatchObject({ title: 'Renamed', status: 'CLOSED' });
      // And an admin still can, anywhere.
      await api().post(`${base}/distributions/${otherDraft}/publish`).set(as(admin)).expect(200);
      await api().post(`${base}/distributions/${otherDraft}/close`).set(as(admin)).expect(200);
    });

    it('writes and gives out assessments for their own tracks only', async () => {
      const other = await generated({ track_id: otherTrackId });
      const make = (body: Record<string, unknown>) =>
        api().post(`${base}/generate`).set(as(tutor)).send(generateBody(body));
      const refused = await make({ track_id: otherTrackId });
      expect(refused.status).toBe(400);
      expect(refused.body.field).toBe('track_id');

      // One with no track is theirs alone: they see it, another tutor does not.
      const own = await make({}).expect(202);
      await ctx.app.get(AssessmentGenerationService).run(own.body.data.task_id as string, true);
      const ownId = (await api().get(`${base}/task/${own.body.data.task_id}`)).body.data.result
        .assessment_id as string;
      const read = await api().get(`${base}/${ownId}`).set(as(tutor)).expect(200);
      expect(read.body.data.questions.q1.correct_answer).toBe(rightAnswer(1));
      const colleague = await createUser(ctx, Role.TRAINER);
      await api().get(`${base}/${ownId}`).set(as(colleague)).expect(404);
      const none = await api().get(base).set(as(colleague)).expect(200);
      expect(none.body.data.total).toBe(0);

      const give = (assessmentId: string, overrides: Record<string, unknown> = {}) =>
        api()
          .post(`${base}/distributions`)
          .set(as(tutor))
          .send(distributionBody(assessmentId, overrides));
      // Not another track's assessment, not to another track, not to the whole cohort.
      const foreign = await give(other);
      expect([foreign.status, foreign.body.field]).toEqual([400, 'assessment_id']);
      const elsewhere = await give(ownId, { track_id: otherTrackId });
      expect([elsewhere.status, elsewhere.body.field]).toEqual([400, 'track_id']);
      const everyone = await give(ownId, { track_id: undefined });
      expect([everyone.status, everyone.body.field]).toEqual([400, 'track_id']);

      const mine = await give(ownId).expect(201);
      const id = mine.body.data.distribution_id as string;
      await api().post(`${base}/distributions/${id}/publish`).set(as(tutor)).expect(200);
      await api().get(`${base}/distributions/${id}/assignments`).set(as(tutor)).expect(200);
      await api().get(`${base}/distributions/${id}`).set(as(colleague)).expect(404);
    });

    it('limits how fast one person can ask for assessments to be written', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 11; i += 1) {
        const res = await api().post(`${base}/generate`).set(as(tutor)).send(generateBody());
        statuses.push(res.status);
      }
      expect(statuses).toEqual([...Array<number>(10).fill(202), 429]);
      // The allowance is each person's own.
      await api().post(`${base}/generate`).set(as(admin)).send(generateBody()).expect(202);
    });
  });

  describe('proctoring and scores', () => {
    it('records events from the taker and summarises them for staff', async () => {
      const assessmentId = await generated({ variant: 'application' });
      const distributionId = await published(assessmentId);
      const applicant = await application();
      const start = await api().post('/api/v1/assessments/sessions/start').send({
        distribution_id: distributionId,
        application_id: applicant.id,
        applicant_email: 'ada@example.com',
      });
      const sessionId = start.body.data.session_id as string;
      const log = (event_type: string, event_data?: object) =>
        api()
          .post(`/api/v1/assessments/sessions/${sessionId}/events`)
          .send({ event_type, event_data });

      const tab = await log('TAB_SWITCH', { count: 1 }).expect(201);
      expect(tab.body.data).toMatchObject({ event_type: 'TAB_SWITCH', is_violation: true });
      ctx.clock.advance(MINUTE);
      await log('FOCUS_REGAINED').expect(201);
      await log('COPY_ATTEMPT').expect(201);
      await log('tab switch').expect(400);

      // Reading the record is for staff.
      await api().get(`/api/v1/assessments/sessions/${sessionId}/events`).expect(401);
      const events = await api()
        .get(`/api/v1/assessments/sessions/${sessionId}/events`)
        .set(as(admin))
        .expect(200);
      expect(events.body.data.total).toBe(3);
      const filtered = await api()
        .get(`/api/v1/assessments/sessions/${sessionId}/events?event_type=TAB_SWITCH`)
        .set(as(admin));
      expect(filtered.body.data.total).toBe(1);

      ctx.clock.advance(4 * MINUTE);
      await api().post(`/api/v1/assessments/sessions/${sessionId}/submit`).send({}).expect(200);
      const summary = await api()
        .get(`/api/v1/assessments/sessions/${sessionId}/summary`)
        .set(as(admin))
        .expect(200);
      expect(summary.body.data).toMatchObject({
        total_events: 3,
        violation_count: 2,
        violations_by_type: { TAB_SWITCH: 1, COPY_ATTEMPT: 1 },
        session_duration_minutes: 5,
        integrity_score: 80,
      });

      // Once submitted, the attempt takes no more events.
      await log('TAB_SWITCH').expect(409);
    });

    it('lists scores with the average and pass rate of what was filtered', async () => {
      const assessmentId = await generated();
      const distributionId = await published(assessmentId);
      for (const [email, correct] of [
        ['a@example.com', 4],
        ['b@example.com', 1],
      ] as const) {
        const learner = await student(email);
        const start = await api()
          .post('/api/v1/assessments/sessions/start')
          .set(as(learner))
          .send({ distribution_id: distributionId });
        await api()
          .post(`/api/v1/assessments/sessions/${start.body.data.session_id}/submit`)
          .set(as(learner))
          .send({ answers: answers(4, correct) })
          .expect(200);
        ctx.clock.advance(MINUTE);
      }

      const all = await api().get('/api/v1/assessments/scores/all').set(as(admin)).expect(200);
      expect(all.body.data).toMatchObject({ total: 2, average_score: 62.5, pass_rate: 50 });
      expect(all.body.data.scores[0]).toMatchObject({
        user_email: 'b@example.com',
        score_percentage: 25,
        passed: false,
        course_type: 'cybersecurity',
      });

      const passed = await api()
        .get(`/api/v1/assessments/${assessmentId}/scores?passed=true&sort_order=asc`)
        .set(as(admin))
        .expect(200);
      expect(passed.body.data).toMatchObject({ total: 1, average_score: 100, pass_rate: 100 });

      const latest = await api()
        .get(`/api/v1/assessments/score/${assessmentId}`)
        .set(as(admin))
        .expect(200);
      expect(latest.body.data.score_percentage).toBe(25);
      await api().get('/api/v1/assessments/scores/all').expect(401);
    });
  });
});
