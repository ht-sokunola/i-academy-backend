import request from 'supertest';
import { ApplicationStatus, CohortStatus, Role, TrackStatus } from '../src/generated/prisma/enums';
import { AssessmentGenerationService } from '../src/modules/assessments/assessment-generation.service';
import {
  GenerationError,
  QuestionGenerator,
} from '../src/modules/assessments/generator/question-generator';
import { SessionsService } from '../src/modules/assessments/sessions.service';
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

  async function student(email?: string): Promise<TestUser> {
    const user = await createUser(ctx, Role.STUDENT, email);
    await ctx.prisma.student.update({ where: { userId: user.id }, data: { cohortId, trackId } });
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
