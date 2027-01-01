import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { CohortStatus, Role, TrackStatus } from '../src/generated/prisma/enums';
import {
  auth,
  createTestApp,
  createUser,
  insertUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

const track = (overrides: Record<string, unknown> = {}) => ({
  name: 'Backend Engineering',
  description: 'APIs, databases and <b>deployment</b>',
  syllabus: [
    { title: 'HTTP', description: 'Requests and responses' },
    { title: 'SQL', description: 'Queries' },
  ],
  ...overrides,
});

describe('Tracks', () => {
  let ctx: TestContext;
  let admin: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    await resetState(ctx);
    admin = await createUser(ctx, Role.ADMIN);
  });

  const api = () => request(ctx.http);
  const create = (body = track()) => api().post('/api/v1/tracks').set(auth(admin.token)).send(body);

  async function insertTutor() {
    const user = await insertUser(ctx, Role.TUTOR, { firstName: 'Tunde' });
    return ctx.prisma.tutor.create({ data: { userId: user.id } });
  }

  it('seeds the standard tracks once, with four of them active', async () => {
    const seed = readFileSync(
      join(__dirname, '../prisma/migrations/20270101140000_seed_tracks/migration.sql'),
      'utf8',
    );
    // A track that already has one of the names is left as it is.
    await create(track({ name: 'network+' })).expect(201);
    await ctx.prisma.$executeRawUnsafe(seed);
    expect(await ctx.prisma.$executeRawUnsafe(seed)).toBe(0);
    expect(await ctx.prisma.track.count()).toBe(12);

    await ctx.prisma.track.deleteMany();
    await ctx.prisma.$executeRawUnsafe(seed);
    // Visitors see the active ones only, in this order.
    const shown = await api().get('/api/v1/tracks').expect(200);
    expect(shown.body.data.map((t: { name: string }) => t.name)).toEqual([
      'A+ (IT Ops)',
      'Network+',
      'Security+',
      'Cloud+',
    ]);
    for (const row of await ctx.prisma.track.findMany()) {
      const syllabus = row.syllabus as { title: string; description: string }[];
      expect(syllabus.length).toBeGreaterThan(3);
      expect(syllabus.every((item) => item.title && item.description)).toBe(true);
    }
  });

  it('creates a draft track with plain text, and keeps names unique', async () => {
    const res = await create().expect(201);
    expect(res.body.data).toMatchObject({
      name: 'Backend Engineering',
      description: 'APIs, databases and deployment',
      status: 'DRAFT',
      cohortCount: 0,
      cohorts: [],
      tutors: [],
      syllabus: [
        { title: 'HTTP', description: 'Requests and responses' },
        { title: 'SQL', description: 'Queries' },
      ],
    });
    const dup = await create(track({ name: 'backend engineering' }));
    expect(dup.status).toBe(409);
    expect(dup.body.field).toBe('name');
  });

  it('validates the syllabus', async () => {
    expect((await create(track({ syllabus: [] }))).status).toBe(400);
    const repeated = await create(
      track({
        syllabus: [
          { title: 'HTTP', description: '' },
          { title: ' http ', description: '' },
        ],
      }),
    );
    expect(repeated.body.message).toBe('Syllabus items must have unique titles');
    const untitled = await create(track({ syllabus: [{ title: '', description: 'x' }] }));
    expect(untitled.body.field).toBe('syllabus.0.title');
  });

  it('keeps changes to admins', async () => {
    const trainer = await createUser(ctx, Role.TRAINER);
    await api().post('/api/v1/tracks').set(auth(trainer.token)).send(track()).expect(403);
    await api().post('/api/v1/tracks').send(track()).expect(401);
    const id = (await create()).body.data.id as string;
    await api().patch(`/api/v1/tracks/${id}`).set(auth(trainer.token)).send({}).expect(403);
    await api()
      .post(`/api/v1/tracks/${id}/tutors`)
      .set(auth(trainer.token))
      .send({ tutors: [] })
      .expect(403);
    await api().delete(`/api/v1/tracks/${id}`).set(auth(trainer.token)).expect(403);
  });

  it('shows visitors only active tracks, without tutor names', async () => {
    const draft = (await create()).body.data.id as string;
    const active = (await create(track({ name: 'Data', status: 'ACTIVE' }))).body.data.id as string;
    const tutor = await insertTutor();
    await api()
      .post(`/api/v1/tracks/${active}/tutors`)
      .set(auth(admin.token))
      .send({ tutors: [{ tutorId: tutor.id, role: 'Lead' }] })
      .expect(200);

    const anonymous = await api().get('/api/v1/tracks').expect(200);
    expect(anonymous.body.data.map((t: { name: string }) => t.name)).toEqual(['Data']);
    expect(anonymous.body.data[0].tutors).toBeUndefined();
    expect(anonymous.body.pagination.total).toBe(1);
    await api().get(`/api/v1/tracks/${draft}`).expect(404);
    await api().get(`/api/v1/tracks/${active}`).expect(200);
    // A stale token on a public route is treated as no token.
    await api().get('/api/v1/tracks').set(auth('stale.token.here')).expect(200);

    const signedIn = await api().get('/api/v1/tracks').set(auth(admin.token)).expect(200);
    expect(signedIn.body.data).toHaveLength(2);
    const one = await api().get(`/api/v1/tracks/${active}`).set(auth(admin.token)).expect(200);
    expect(one.body.data.tutors).toEqual([
      { id: tutor.id, role: 'Lead', firstName: 'Tunde', lastName: 'Adebayo' },
    ]);
    const drafts = await api().get('/api/v1/tracks?status=DRAFT').set(auth(admin.token));
    expect(drafts.body.data.map((t: { id: string }) => t.id)).toEqual([draft]);
  });

  it('filters by cohort', async () => {
    const id = (await create(track({ status: 'ACTIVE' }))).body.data.id as string;
    await create(track({ name: 'Other', status: 'ACTIVE' }));
    const cohort = await ctx.prisma.cohort.create({
      data: {
        name: 'Cohort 5',
        description: 'x',
        startDate: new Date('2027-03-01'),
        endDate: new Date('2027-09-01'),
        maxStudents: 30,
        status: CohortStatus.ACTIVE,
        tracks: { create: { trackId: id } },
      },
    });
    const res = await api().get(`/api/v1/tracks?cohortId=${cohort.id}`).expect(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      id,
      cohortCount: 1,
      cohorts: [{ id: cohort.id, name: 'Cohort 5', status: 'ACTIVE' }],
    });
  });

  it('updates a track', async () => {
    const id = (await create()).body.data.id as string;
    const res = await api()
      .patch(`/api/v1/tracks/${id}`)
      .set(auth(admin.token))
      .send({ name: 'Backend', status: 'ACTIVE' })
      .expect(200);
    expect(res.body.data).toMatchObject({ name: 'Backend', status: 'ACTIVE' });
    expect(res.body.data.syllabus).toHaveLength(2);
    await api()
      .patch('/api/v1/tracks/7b0e4a52-5f0f-4a39-9c59-0d0f0b4f1a11')
      .set(auth(admin.token))
      .send({ name: 'X' })
      .expect(404);
  });

  it('adds tutors once, however often they are sent', async () => {
    const id = (await create()).body.data.id as string;
    const tutor = await insertTutor();
    const add = (tutors: unknown[]) =>
      api().post(`/api/v1/tracks/${id}/tutors`).set(auth(admin.token)).send({ tutors });
    await add([{ tutorId: tutor.id }]).expect(200);
    const again = await add([{ tutorId: tutor.id, role: 'Lead' }]).expect(200);
    expect(again.body.data.tutors).toEqual([
      { id: tutor.id, role: 'Lead', firstName: 'Tunde', lastName: 'Adebayo' },
    ]);
    const missing = await add([{ tutorId: '7b0e4a52-5f0f-4a39-9c59-0d0f0b4f1a11' }]);
    expect(missing.status).toBe(400);
    expect((await add([])).status).toBe(400);
  });

  it('sets the whole list of tutors, so one left out is taken off', async () => {
    const id = (await create()).body.data.id as string;
    const tutor = await insertTutor();
    const url = `/api/v1/tracks/${id}/tutors`;
    const put = (tutors: unknown[]) => api().put(url).set(auth(admin.token)).send({ tutors });
    const set = await put([{ tutorId: tutor.id, role: 'Lead' }]).expect(200);
    expect(set.body.data.tutors).toMatchObject([{ id: tutor.id, role: 'Lead' }]);
    const kept = await put([{ tutorId: tutor.id }]).expect(200);
    expect(kept.body.data.tutors).toMatchObject([{ id: tutor.id, role: null }]);
    await put([{ tutorId: tutor.id }, { tutorId: tutor.id }]).expect(400);
    await put([{ tutorId: '7b0e4a52-5f0f-4a39-9c59-0d0f0b4f1a11' }]).expect(400);
    const trainer = await createUser(ctx, Role.TRAINER);
    await api().put(url).set(auth(trainer.token)).send({ tutors: [] }).expect(403);
    expect((await put([]).expect(200)).body.data.tutors).toEqual([]);
  });

  it('archives a track unless a live cohort or enrolled student depends on it', async () => {
    const id = (await create(track({ status: 'ACTIVE' }))).body.data.id as string;
    const cohort = await ctx.prisma.cohort.create({
      data: {
        name: 'Cohort 5',
        description: 'x',
        startDate: new Date('2027-03-01'),
        endDate: new Date('2027-09-01'),
        maxStudents: 30,
        status: CohortStatus.UPCOMING,
        tracks: { create: { trackId: id } },
      },
    });
    const blocked = await api().delete(`/api/v1/tracks/${id}`).set(auth(admin.token));
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toBe(
      'This track is in use by 1 active cohort and cannot be archived.',
    );

    await ctx.prisma.cohort.update({
      where: { id: cohort.id },
      data: { status: CohortStatus.COMPLETED },
    });
    const done = await api().delete(`/api/v1/tracks/${id}`).set(auth(admin.token)).expect(200);
    expect(done.body.data.status).toBe(TrackStatus.ARCHIVED);
    expect(await ctx.prisma.track.count()).toBe(1);
    const twice = await api().delete(`/api/v1/tracks/${id}`).set(auth(admin.token));
    expect(twice.body.message).toBe('Track is already archived');
  });
});
