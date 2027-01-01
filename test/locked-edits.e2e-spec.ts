import request from 'supertest';
import {
  AssessmentDistributionStatus,
  AssessmentStatus,
  CohortStatus,
  Role,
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

const id = (n: number) => `0190b000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const SYLLABUS = ['One', 'Two', 'Three', 'Four'].map((title) => ({ title, description: 'x' }));

/** An edit is refused when something people have already done depends on what it changes. */
describe('Edits that would reach into records in use', () => {
  let ctx: TestContext;
  let superAdmin: TestUser;
  let admin: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    await resetState(ctx);
    // Half way through the cohort below.
    ctx.clock.set('2027-03-06T12:00:00Z');
    superAdmin = await createUser(ctx, Role.SUPER_ADMIN);
    admin = await createUser(ctx, Role.ADMIN);
  });

  const patch = (path: string, body: object, user = admin) =>
    request(ctx.http).patch(`/api/v1${path}`).set(auth(user.token)).send(body);
  const cohort = (data: object = {}) =>
    ctx.prisma.cohort.create({
      data: {
        name: 'Cohort 7',
        description: 'x',
        startDate: new Date('2027-03-01'),
        endDate: new Date('2027-03-12'),
        maxStudents: 30,
        status: CohortStatus.ACTIVE,
        ...data,
      },
    });
  const track = (cohortId?: string) =>
    ctx.prisma.track.create({
      data: {
        name: 'Cloud',
        description: 'x',
        syllabus: SYLLABUS,
        status: TrackStatus.ACTIVE,
        ...(cohortId ? { cohorts: { create: { cohortId } } } : {}),
      },
    });
  it('goes by what tutors marked as taught once they have marked anything', async () => {
    const running = await cohort();
    const cloud = await track(running.id);
    const tutor = await createUser(ctx, Role.TUTOR);
    const other = await createUser(ctx, Role.TUTOR);
    const record = await ctx.prisma.tutor.upsert({
      where: { userId: tutor.id },
      update: {},
      create: { userId: tutor.id },
    });
    await ctx.prisma.trackTutor.create({ data: { trackId: cloud.id, tutorId: record.id } });
    const path = `/api/v1/cohorts/${running.id}/syllabus`;
    const mark = (title: string, taught: boolean, user = tutor) =>
      request(ctx.http).put(`${path}/${cloud.id}`).set(auth(user.token)).send({ title, taught });
    const locks = async () => {
      const res = await request(ctx.http)
        .get(`/api/v1/tracks/${cloud.id}`)
        .set(auth(admin.token))
        .expect(200);
      return res.body.data.locks.syllabus as boolean[];
    };
    // Half way through: the estimate.
    expect(await locks()).toEqual([true, true, false, false]);

    expect((await mark('One', true, other)).status).toBe(404);
    await request(ctx.http).get(path).set(auth(other.token)).expect(404);
    expect((await mark('Nine', true)).status).toBe(400);
    const marked = await mark('Three', true);
    expect(marked.status).toBe(200);
    expect(marked.body.data[0].items.map((i: { taughtAt: string | null }) => !!i.taughtAt)).toEqual(
      [false, false, true, false],
    );
    expect(await locks()).toEqual([false, false, true, false]);
    // Taking the last mark back brings the estimate back.
    await mark('Three', false).expect(200);
    expect(await locks()).toEqual([true, true, false, false]);

    await ctx.prisma.cohort.update({
      where: { id: running.id },
      data: { status: CohortStatus.COMPLETED },
    });
    expect((await mark('One', true, admin)).status).toBe(409);
  });

  const assessment = (data: object = {}) =>
    ctx.prisma.assessment.create({
      data: {
        id: id(1),
        courseType: 'cloud',
        difficulty: 'easy',
        questionType: 'mcq',
        variant: 'track',
        numQuestions: 1,
        estimatedDuration: 5,
        status: AssessmentStatus.READY,
        ...data,
      },
    });

  it('keeps the syllabus a running cohort has covered or been tested on', async () => {
    const { id: cohortId } = await cohort();
    const { id: trackId } = await track(cohortId);
    await assessment({ cohortId, trackId, focusAreas: ['Four'] });
    const path = `/tracks/${trackId}`;
    const [one, two, three, four] = SYLLABUS;

    const shown = await request(ctx.http).get(`/api/v1${path}`).set(auth(admin.token)).expect(200);
    expect(shown.body.data.locks).toEqual({
      name: true,
      status: true,
      syllabus: [true, true, false, true],
    });
    const visitor = await request(ctx.http).get(`/api/v1${path}`).expect(200);
    expect(visitor.body.data.locks).toBeUndefined();

    for (const syllabus of [
      [{ ...one, description: 'Reworded' }, two, three, four],
      [two, one, three, four],
      [one, two, three],
    ]) {
      const refused = await patch(path, { syllabus }).expect(409);
      expect(refused.body.message).toMatch(/can’t be changed, moved or removed/);
    }
    await patch(path, { name: 'Cloud 2' }).expect(409);
    await patch(path, { status: TrackStatus.INACTIVE }).expect(409);

    // What lies ahead is open, and sending back what has not changed is fine.
    const syllabus = [
      one,
      two,
      { title: 'Three, updated', description: 'y' },
      four,
      { ...one, title: 'Five' },
    ];
    const saved = await patch(path, {
      name: 'Cloud',
      status: 'ACTIVE',
      description: 'New',
      syllabus,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.data.syllabus).toEqual(syllabus);
  });

  it('leaves a track no cohort is running on open to change', async () => {
    const { id: done } = await cohort({ status: CohortStatus.COMPLETED });
    const { id: trackId } = await track(done);
    await patch(`/tracks/${trackId}`, {
      name: 'Cloud 2',
      status: TrackStatus.INACTIVE,
      syllabus: [{ title: 'New', description: 'y' }],
    }).expect(200);

    // An upcoming cohort has been taught nothing yet, but needs the track to stay on offer.
    const { id: next } = await cohort({ status: CohortStatus.UPCOMING });
    await patch(`/tracks/${trackId}`, { status: TrackStatus.ACTIVE }).expect(200);
    await ctx.prisma.cohortTrack.create({ data: { cohortId: next, trackId } });
    await patch(`/tracks/${trackId}`, { syllabus: SYLLABUS, name: 'Cloud 3' }).expect(200);
    await patch(`/tracks/${trackId}`, { status: TrackStatus.DRAFT }).expect(409);
  });

  it('fixes what a cohort has been through', async () => {
    const form = (name: string) =>
      ctx.prisma.applicationForm.create({ data: { name, fields: [] } });
    const first = await form('Apply');
    const other = await form('Other');
    const running = await cohort({
      applicationFormId: first.id,
      entryTestStartAt: new Date('2027-03-02T09:00:00Z'),
      entryTestEndAt: new Date('2027-03-08T09:00:00Z'),
    });
    const path = `/cohorts/${running.id}`;
    const started = await patch(path, { startDate: '2027-03-03' }, superAdmin).expect(409);
    expect(started.body.message).toMatch(/already started/);

    // Nobody has applied yet, so the form and test dates may still change.
    await patch(path, { applicationFormId: other.id }).expect(200);
    await ctx.prisma.application.create({
      data: {
        applicantEmail: 'ada@example.com',
        firstName: 'Ada',
        lastName: 'Obi',
        cohortId: running.id,
        applicationFormId: other.id,
      },
    });
    await patch(path, { applicationFormId: first.id }).expect(409);
    await patch(path, { entryTestStartAt: '2027-03-07T09:00:00Z' }).expect(409);
    await patch(path, { entryTestEndAt: '2027-03-07T09:00:00Z' }).expect(409);
    await patch(path, { entryTestEndAt: '2027-03-09T09:00:00Z', name: 'Renamed' }).expect(200);

    const done = await cohort({ status: CohortStatus.COMPLETED });
    await patch(`/cohorts/${done.id}`, { name: 'Rewritten' }, superAdmin).expect(409);
  });

  it('keeps the questions applicants have answered', async () => {
    const colour = {
      id: 'field-1',
      type: 'select',
      label: 'Colour',
      options: [{ label: 'Red', value: 'red' }],
    };
    const built = {
      id: 'system-track',
      type: 'select',
      label: 'Preferred Track',
      isSystem: true,
      options: [{ label: 'Cloud', value: 'a' }],
    };
    const form = await ctx.prisma.applicationForm.create({
      data: { name: 'Apply', fields: [built, colour] },
    });
    const path = `/application-forms/${form.id}`;
    await ctx.prisma.application.create({
      data: {
        applicantEmail: 'ada@example.com',
        firstName: 'Ada',
        lastName: 'Obi',
        applicationFormId: form.id,
      },
    });
    for (const fields of [
      [built],
      [built, { ...colour, label: 'Shade' }],
      [built, { ...colour, type: 'radio' }],
      [built, { ...colour, options: [{ label: 'Blue', value: 'blue' }] }],
    ]) {
      const refused = await patch(path, { fields }).expect(409);
      expect(refused.body.message).toMatch(/already answered “Colour”/);
    }
    await patch(path, {
      name: 'Apply 2',
      fields: [
        { id: 'field-2', type: 'text', label: 'Extra' },
        {
          ...colour,
          helpText: 'Pick one',
          options: [...colour.options, { label: 'B', value: 'b' }],
        },
        // The builder fills this one from whichever cohort is taking applications.
        { ...built, options: [{ label: 'Security', value: 'b' }] },
      ],
    }).expect(200);
  });

  it('holds everyone to the same test once someone has started', async () => {
    await assessment();
    const given = await ctx.prisma.assessmentDistribution.create({
      data: {
        id: id(2),
        assessmentId: id(1),
        title: 'Week 1',
        status: AssessmentDistributionStatus.ACTIVE,
        availableFrom: new Date('2027-03-01T09:00:00Z'),
        availableUntil: new Date('2027-03-10T09:00:00Z'),
        maxAttempts: 2,
        timeLimitMinutes: 30,
      },
    });
    const put = (body: object) =>
      request(ctx.http)
        .put(`/api/v1/assessments/distributions/${given.id}`)
        .set(auth(admin.token))
        .send(body);
    await put({ passing_score: 60 }).expect(200);

    await ctx.prisma.assessmentAssignment.create({
      data: {
        id: id(3),
        distributionId: given.id,
        assessmentId: id(1),
        email: 'ada@example.com',
        name: 'Ada',
        sessions: {
          create: {
            id: id(4),
            assessmentId: id(1),
            distributionId: given.id,
            questionOrder: [],
            timeLimitMinutes: 30,
            startedAt: new Date('2027-03-06T10:00:00Z'),
            expiresAt: new Date('2027-03-06T10:30:00Z'),
          },
        },
      },
    });
    for (const body of [
      { passing_score: 50 },
      { time_limit_minutes: 20 },
      { is_proctored: true },
      { max_attempts: 1 },
      { available_until: '2027-03-09T09:00:00Z' },
    ]) {
      await put(body).expect(409);
    }
    await put({
      title: 'Week one',
      passing_score: 60,
      max_attempts: 3,
      available_until: '2027-03-11T09:00:00Z',
    }).expect(200);
  });

  it('keeps the role of someone with a student record or a track to teach', async () => {
    const student = await createUser(ctx, Role.STUDENT);
    const tutor = await createUser(ctx, Role.TUTOR);
    const { id: trackId } = await track();
    const { id: tutorId } = await ctx.prisma.tutor.upsert({
      where: { userId: tutor.id },
      create: { userId: tutor.id },
      update: {},
    });
    await ctx.prisma.trackTutor.create({ data: { trackId, tutorId } });
    const role = (user: TestUser, to: Role) =>
      patch(`/users/${user.id}/role`, { role: to }, superAdmin);
    await role(student, Role.ADMIN).expect(409);
    await role(tutor, Role.ADMIN).expect(409);
    await role(tutor, Role.TRAINER).expect(200);
    await ctx.prisma.trackTutor.deleteMany();
    await role(tutor, Role.ADMIN).expect(200);
  });
});
