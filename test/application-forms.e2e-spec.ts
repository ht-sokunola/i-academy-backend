import request from 'supertest';
import { Role } from '../src/generated/prisma/enums';
import {
  auth,
  createTestApp,
  createUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

const field = (overrides: Record<string, unknown> = {}) => ({
  id: 'field-1',
  type: 'text',
  label: 'Full name',
  placeholder: '',
  helpText: '',
  colSpan: 2,
  validation: {
    required: true,
    minLength: '2',
    maxLength: '',
    min: '',
    max: '',
    pattern: '',
    customMessage: '',
    acceptedFiles: '',
  },
  options: [],
  optionsSource: 'manual',
  ...overrides,
});

describe('Application forms', () => {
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
  const create = (body: Record<string, unknown>) =>
    api().post('/api/v1/application-forms').set(auth(admin.token)).send(body);

  it('stores a form as the builder sends it and lists it with its use', async () => {
    const created = await create({
      name: '  Cohort 7 <b>application</b> ',
      description: 'Entry form',
      isActive: true,
      fields: [
        field({ isSystem: true, id: 'system-track', type: 'select', label: 'Track' }),
        field({
          id: 'field-2',
          type: 'multiselect',
          label: 'Skills',
          options: [{ label: 'Python', value: 'python' }],
        }),
      ],
    }).expect(201);
    expect(created.body.data).toMatchObject({
      name: 'Cohort 7 application',
      isActive: true,
      cohortsCount: 0,
      applicationsCount: 0,
    });
    // Each field keeps its place even when the builder leaves `order` out.
    expect(
      created.body.data.fields.map((f: { id: string; order: number }) => [f.id, f.order]),
    ).toEqual([
      ['system-track', 0],
      ['field-2', 1],
    ]);
    expect(created.body.data.fields[0]).toMatchObject({ isSystem: true, required: false });

    const list = await api()
      .get('/api/v1/application-forms?active=true&search=cohort')
      .set(auth(admin.token))
      .expect(200);
    expect(list.body.pagination).toMatchObject({ total: 1, page: 1 });
    const inactive = await api()
      .get('/api/v1/application-forms?active=false')
      .set(auth(admin.token));
    expect(inactive.body.data).toEqual([]);
  });

  it('rejects a form it cannot use', async () => {
    const noName = await create({ name: ' ', fields: [] });
    expect(noName.status).toBe(400);
    const badType = await create({ name: 'A', fields: [field({ type: 'slider' })] });
    expect(badType.status).toBe(400);
    const unknownKey = await create({ name: 'A', fields: [field({ onClick: 'x' })] });
    expect(unknownKey.status).toBe(400);
    const twice = await create({ name: 'A', fields: [field(), field()] });
    expect(twice.status).toBe(400);
    expect(twice.body.field).toBe('fields');
  });

  it('lets an applicant read a form, without where its options are fetched from', async () => {
    const created = await create({
      name: 'Apply',
      fields: [
        field({
          type: 'select',
          optionsSource: 'api',
          apiConfig: {
            url: 'https://example.com/states',
            headers: { Authorization: 'Bearer secret' },
            responsePath: 'data',
          },
        }),
      ],
    }).expect(201);
    const id = created.body.data.id as string;

    const visitor = await api().get(`/api/v1/application-forms/${id}`).expect(200);
    expect(visitor.body.data.fields[0]).toMatchObject({ label: 'Full name', optionsSource: 'api' });
    expect(JSON.stringify(visitor.body)).not.toContain('secret');
    expect(visitor.body.data.cohortsCount).toBeUndefined();

    const student = await createUser(ctx, Role.STUDENT);
    const asStudent = await api().get(`/api/v1/application-forms/${id}`).set(auth(student.token));
    expect(asStudent.body.data.fields[0].apiConfig).toBeUndefined();

    const asAdmin = await api().get(`/api/v1/application-forms/${id}`).set(auth(admin.token));
    expect(asAdmin.body.data.fields[0].apiConfig.headers.Authorization).toBe('Bearer secret');
    expect(asAdmin.body.data.cohorts).toEqual([]);

    // Everything but reading one form is for admins.
    await api().get('/api/v1/application-forms').expect(401);
    await api().get('/api/v1/application-forms').set(auth(student.token)).expect(403);
    await api()
      .post(`/api/v1/application-forms/${id}/duplicate`)
      .set(auth(student.token))
      .expect(403);
    await api().get('/api/v1/application-forms/0190a000-0000-7000-8000-000000000000').expect(404);
  });

  it('changes and copies a form, and keeps one in use switched on', async () => {
    const created = await create({ name: 'Apply', fields: [field()] }).expect(201);
    const id = created.body.data.id as string;

    const updated = await api()
      .patch(`/api/v1/application-forms/${id}`)
      .set(auth(admin.token))
      .send({
        description: 'Second draft',
        fields: [field({ label: 'Name' }), field({ id: 'f2' })],
      })
      .expect(200);
    expect(updated.body.data).toMatchObject({ name: 'Apply', description: 'Second draft' });
    expect(updated.body.data.fields).toHaveLength(2);

    const copy = await api()
      .post(`/api/v1/application-forms/${id}/duplicate`)
      .set(auth(admin.token))
      .expect(201);
    expect(copy.body.data).toMatchObject({ name: 'Copy of Apply', isActive: false });
    expect(copy.body.data.fields).toEqual(updated.body.data.fields);
    expect(copy.body.data.id).not.toBe(id);

    await ctx.prisma.cohort.create({
      data: {
        name: 'Cohort 7',
        description: 'x',
        startDate: new Date('2027-03-01'),
        endDate: new Date('2027-09-01'),
        maxStudents: 30,
        acceptingApplications: true,
        applicationFormId: id,
      },
    });
    const off = await api()
      .patch(`/api/v1/application-forms/${id}`)
      .set(auth(admin.token))
      .send({ isActive: false });
    expect(off.status).toBe(409);
    expect(off.body.field).toBe('isActive');
    const detail = await api().get(`/api/v1/application-forms/${id}`).set(auth(admin.token));
    expect(detail.body.data).toMatchObject({ cohortsCount: 1, isActive: true });
    expect(detail.body.data.cohorts[0]).toMatchObject({
      name: 'Cohort 7',
      acceptingApplications: true,
    });
  });
});
