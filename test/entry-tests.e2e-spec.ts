import request from 'supertest';
import { AssessmentStatus, CohortStatus, Role, TrackStatus } from '../src/generated/prisma/enums';
import { AssessmentGenerationService } from '../src/modules/assessments/assessment-generation.service';
import { AssessmentProvisioningService } from '../src/modules/assessments/assessment-provisioning.service';
import {
  GenerationError,
  QuestionGenerator,
} from '../src/modules/assessments/generator/question-generator';
import {
  auth,
  createTestApp,
  createUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

const NOW = '2027-01-20T12:00:00+01:00';

/** The entry test the portal makes for each track of an active cohort. */
describe('Entry tests for active cohorts', () => {
  let ctx: TestContext;
  let admin: TestUser;
  let provisioning: AssessmentProvisioningService;
  let generation: AssessmentGenerationService;
  let cyber: string;
  let cloud: string;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
    provisioning = ctx.app.get(AssessmentProvisioningService);
    generation = ctx.app.get(AssessmentGenerationService);
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    jest.restoreAllMocks();
    ctx.clock.set(NOW);
    await resetState(ctx);
    admin = await createUser(ctx, Role.ADMIN);
    const track = (name: string, syllabus: object[]) =>
      ctx.prisma.track.create({
        data: { name, description: 'x', status: TrackStatus.ACTIVE, syllabus },
      });
    cyber = (await track('Cybersecurity', [{ title: 'Networks' }, { title: 'Cryptography' }])).id;
    cloud = (await track('Cloud', [])).id;
  });

  const api = () => request(ctx.http);
  const cohort = (overrides: Record<string, unknown> = {}) =>
    api()
      .post('/api/v1/cohorts')
      .set(auth(admin.token))
      .send({
        name: 'Cohort 7',
        description: 'x',
        tracks: [cyber, cloud],
        startDate: '2027-03-01',
        endDate: '2027-09-01',
        maxStudents: 30,
        status: 'ACTIVE',
        ...overrides,
      });
  const actions = (outcomes: { track: string; action: string }[]) =>
    Object.fromEntries(outcomes.map((o) => [o.track, o.action]));
  /** Runs the worker's generation job for every assessment still waiting. */
  async function runGenerations(): Promise<void> {
    const tasks = await ctx.prisma.assessmentTask.findMany({ where: { status: 'PENDING' } });
    for (const task of tasks) await generation.run(task.id, true);
  }
  const distributions = (cohortId: string) =>
    api().get(`/api/v1/assessments/distributions?cohortId=${cohortId}`).set(auth(admin.token));

  it('writes a test per track, then opens each to applicants, and stops there', async () => {
    const id = (await cohort().expect(201)).body.data.id as string;

    expect(actions(await provisioning.provisionCohort(id))).toEqual({
      Cybersecurity: 'generating',
      Cloud: 'generating',
    });
    const written = await ctx.prisma.assessment.findMany({ orderBy: { courseType: 'asc' } });
    expect(written.map((a) => [a.courseType, a.variant, a.numQuestions, a.focusAreas])).toEqual([
      ['Cloud', 'application', 20, ['Cloud']],
      ['Cybersecurity', 'application', 20, ['Networks', 'Cryptography']],
    ]);
    expect(written.map((a) => [a.knowledgeQuestions, a.aptitudeQuestions])).toEqual([
      [10, 10],
      [10, 10],
    ]);
    // Asking again while they are being written starts nothing new.
    expect(actions(await provisioning.provisionCohort(id))).toEqual({
      Cybersecurity: 'waiting',
      Cloud: 'waiting',
    });

    await runGenerations();
    expect(actions(await provisioning.provisionCohort(id))).toEqual({
      Cybersecurity: 'opened',
      Cloud: 'opened',
    });
    const list = await distributions(id).expect(200);
    expect(list.body.data.distributions).toHaveLength(2);
    const forCyber = list.body.data.distributions.find(
      (d: { track_name: string }) => d.track_name === 'Cybersecurity',
    );
    expect(forCyber).toMatchObject({
      title: 'Cybersecurity Application Assessment - Cohort 7',
      status: 'ACTIVE',
      target_type: 'GROUP',
      max_attempts: 1,
      passing_score: 50,
      time_limit_minutes: 30,
      is_proctored: true,
      // No application window on the cohort, so the test follows its run dates.
      available_from: '2027-03-01T00:00:00.000Z',
      available_until: '2027-09-01T00:00:00.000Z',
    });

    expect(actions(await provisioning.provisionCohort(id))).toEqual({
      Cybersecurity: 'open',
      Cloud: 'open',
    });
    expect(await ctx.prisma.assessment.count()).toBe(2);
    expect(await ctx.prisma.assessmentDistribution.count()).toBe(2);
  });

  it('sizes the two sections as the cohort says', async () => {
    const created = await cohort({
      tracks: [cyber],
      entryKnowledgeQuestions: 12,
      entryAptitudeQuestions: 20,
    }).expect(201);
    expect(created.body.data).toMatchObject({
      entryKnowledgeQuestions: 12,
      entryAptitudeQuestions: 20,
    });
    const id = created.body.data.id as string;
    await provisioning.provisionCohort(id);
    await runGenerations();
    await provisioning.provisionCohort(id);
    // 32 questions need more than the usual 30 minutes.
    expect((await distributions(id)).body.data.distributions[0].time_limit_minutes).toBe(48);
    const sections = await ctx.prisma.assessmentQuestion.groupBy({
      by: ['section'],
      _count: true,
      orderBy: { section: 'asc' },
    });
    expect(sections.map((row) => [row.section, row._count])).toEqual([
      ['aptitude', 20],
      ['track_knowledge', 12],
    ]);
    expect((await cohort({ entryAptitudeQuestions: 0 })).status).toBe(400);
  });

  it('follows the entry test dates and covers a track added later', async () => {
    const form = await ctx.prisma.applicationForm.create({ data: { name: 'Apply', fields: [] } });
    const id = (
      await cohort({
        tracks: [cyber],
        applicationFormId: form.id,
        acceptingApplications: true,
        applicationStartAt: '2027-01-10T00:00:00Z',
        applicationEndAt: '2027-02-10T00:00:00Z',
        entryTestStartAt: '2027-01-25T08:00:00Z',
        entryTestEndAt: '2027-02-14T17:30:00Z',
      }).expect(201)
    ).body.data.id as string;
    await provisioning.provisionCohort(id);
    await runGenerations();
    await provisioning.provisionCohort(id);
    const first = (await distributions(id)).body.data.distributions[0];
    expect(first).toMatchObject({
      available_from: '2027-01-25T08:00:00.000Z',
      available_until: '2027-02-14T17:30:00.000Z',
    });

    await api()
      .patch(`/api/v1/cohorts/${id}`)
      .set(auth(admin.token))
      .send({ tracks: [cyber, cloud] })
      .expect(200);
    expect(
      actions(await provisioning.provisionActive().then(() => provisioning.provisionCohort(id))),
    ).toEqual({
      Cybersecurity: 'open',
      Cloud: 'waiting',
    });
  });

  it('moves a published test with the dates, and never writes one after they pass', async () => {
    const id = (
      await cohort({
        tracks: [cyber],
        entryTestStartAt: '2027-01-20T08:00:00Z',
        entryTestEndAt: '2027-01-25T17:00:00Z',
      }).expect(201)
    ).body.data.id as string;
    await provisioning.provisionCohort(id);
    await runGenerations();
    await provisioning.provisionCohort(id);

    ctx.clock.set('2027-01-26T09:00:00+01:00');
    expect(await provisioning.provisionCohort(id)).toEqual([]);
    expect(await ctx.prisma.assessment.count()).toBe(1);

    admin = await createUser(ctx, Role.ADMIN);
    await api()
      .patch(`/api/v1/cohorts/${id}`)
      .set(auth(admin.token))
      .send({ entryTestEndAt: '2027-01-30T17:00:00Z' })
      .expect(200);
    expect((await distributions(id)).body.data.distributions).toEqual([
      expect.objectContaining({
        status: 'ACTIVE',
        available_from: '2027-01-20T08:00:00.000Z',
        available_until: '2027-01-30T17:00:00.000Z',
      }),
    ]);
    expect(actions(await provisioning.provisionCohort(id))).toEqual({ Cybersecurity: 'open' });
  });

  it('writes them for an upcoming cohort that takes applications', async () => {
    const form = await ctx.prisma.applicationForm.create({ data: { name: 'Apply', fields: [] } });
    const id = (
      await cohort({
        status: 'UPCOMING',
        tracks: [cyber],
        acceptingApplications: true,
        applicationFormId: form.id,
        applicationStartAt: '2027-01-10',
        applicationEndAt: '2027-02-10',
        entryTestStartAt: '2027-01-25T08:00:00Z',
        entryTestEndAt: '2027-02-14T17:30:00Z',
      }).expect(201)
    ).body.data.id as string;
    expect(actions(await provisioning.provisionCohort(id))).toEqual({
      Cybersecurity: 'generating',
    });
    await runGenerations();
    expect(actions(await provisioning.provisionCohort(id))).toEqual({ Cybersecurity: 'opened' });
    expect(await provisioning.provisionActive()).toBe(1);
  });

  it('leaves a cohort alone when it is not active, has a draft, or keeps failing', async () => {
    const draft = (await cohort({ status: 'DRAFT' }).expect(201)).body.data.id as string;
    expect(await provisioning.provisionCohort(draft)).toEqual([]);

    // An upcoming cohort needs its tests only once it takes applications.
    const later = { startDate: '2027-10-01', endDate: '2028-03-01', tracks: [cyber] };
    const next = (await cohort({ name: 'Next', status: 'UPCOMING', ...later }).expect(201)).body
      .data.id as string;
    expect(await provisioning.provisionCohort(next)).toEqual([]);

    const id = (await cohort({ name: 'Cohort 8', tracks: [cyber] }).expect(201)).body.data
      .id as string;
    jest
      .spyOn(ctx.app.get(QuestionGenerator), 'generate')
      .mockRejectedValue(new GenerationError('The model declined.', false));
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect(actions(await provisioning.provisionCohort(id))).toEqual({
        Cybersecurity: 'generating',
      });
      await runGenerations();
    }
    expect(await ctx.prisma.assessment.count({ where: { status: AssessmentStatus.FAILED } })).toBe(
      3,
    );
    expect(actions(await provisioning.provisionCohort(id))).toEqual({ Cybersecurity: 'gave-up' });
    // A day later it tries again.
    ctx.clock.advance(25 * 60 * 60 * 1000);
    expect(actions(await provisioning.provisionCohort(id))).toEqual({
      Cybersecurity: 'generating',
    });

    // An admin preparing one by hand is not overtaken.
    jest.restoreAllMocks();
    await runGenerations();
    const ready = await ctx.prisma.assessment.findFirstOrThrow({
      where: { status: AssessmentStatus.READY },
    });
    await api()
      .post('/api/v1/assessments/distributions')
      .set(auth(admin.token))
      .send({
        assessment_id: ready.id,
        title: 'By hand',
        cohort_id: id,
        track_id: cyber,
        available_from: '2027-01-19T08:00:00.000Z',
        available_until: '2027-01-27T08:00:00.000Z',
      })
      .expect(201);
    expect(actions(await provisioning.provisionCohort(id))).toEqual({ Cybersecurity: 'left' });
    expect(await ctx.prisma.cohort.count({ where: { status: CohortStatus.ACTIVE } })).toBe(1);
  });
});
