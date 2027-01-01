import request from 'supertest';
import { MemoryObjectStorage } from '../src/core/storage/memory-object-storage';
import { ObjectStorage } from '../src/core/storage/object-storage';
import { Role, TrackStatus, TutorStatus, UserStatus } from '../src/generated/prisma/enums';
import {
  auth,
  createTestApp,
  createUser,
  lastEmailTo,
  login,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

const NOW = '2027-01-20T12:00:00+01:00';
const MISSING = '0190a000-0000-7000-8000-000000000000';
const PDF = Buffer.from('%PDF-1.4 a small document').toString('base64');
const NEW_PASSWORD = 'BrandNewPass99!';

describe('Tutors', () => {
  let ctx: TestContext;
  let storage: MemoryObjectStorage;
  let admin: TestUser;
  let student: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
    storage = ctx.app.get(ObjectStorage);
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    ctx.clock.set(NOW);
    await resetState(ctx);
    storage.files.clear();
    admin = await createUser(ctx, Role.ADMIN);
    student = await createUser(ctx, Role.STUDENT);
  });

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  const tutorBody = {
    email: 'Bisi@Example.com',
    firstName: 'Bisi',
    lastName: 'Okafor',
    phone: '08035550000',
    headline: 'Security <i>engineer</i>',
    timezone: 'Africa/Lagos',
    yearsExperience: 8,
    specialties: ['Networks', ' Networks ', 'Cloud'],
    availability: [
      { dayOfWeek: 3, startTime: '14:00', endTime: '16:00' },
      { dayOfWeek: 1, startTime: '09:00', endTime: '12:30', note: 'Mornings' },
    ],
  };
  const createTutor = async (body: object = tutorBody) =>
    (await api().post('/api/v1/tutors').set(as(admin)).send(body).expect(201)).body.data as {
      id: string;
      user: { id: string };
    };

  it('adds a tutor, invites them, and marks them active once they choose a password', async () => {
    const res = await api().post('/api/v1/tutors').set(as(admin)).send(tutorBody).expect(201);
    expect(res.body.data).toMatchObject({
      status: 'INVITED',
      headline: 'Security engineer',
      timezone: 'Africa/Lagos',
      yearsExperience: 8,
      specialties: ['Networks', 'Cloud'],
      user: { email: 'bisi@example.com', role: 'TUTOR', status: 'ACTIVE', firstName: 'Bisi' },
      availability: [
        { dayOfWeek: 1, startTime: '09:00', endTime: '12:30', note: 'Mornings' },
        { dayOfWeek: 3, startTime: '14:00', endTime: '16:00', note: null },
      ],
      documents: [],
      tracks: [],
    });

    const email = await lastEmailTo(ctx, 'bisi@example.com');
    expect(email?.templateKey).toBe('user-invitation');
    const token = new URL(email!.payload.data.SetupUrl).searchParams.get('token');
    await api()
      .post('/api/v1/auth/reset-password')
      .send({ token, password: NEW_PASSWORD })
      .expect(200);
    expect((await login(ctx, 'bisi@example.com', NEW_PASSWORD)).status).toBe(200);
    const tutor = await ctx.prisma.tutor.findUniqueOrThrow({ where: { id: res.body.data.id } });
    expect(tutor.status).toBe(TutorStatus.ACTIVE);

    const again = await api().post('/api/v1/tutors').set(as(admin)).send(tutorBody).expect(409);
    expect(again.body.field).toBe('email');
    // An email that already belongs to a student cannot become a tutor's.
    const taken = await api()
      .post('/api/v1/tutors')
      .set(as(admin))
      .send({ ...tutorBody, email: student.email })
      .expect(409);
    expect(taken.body.field).toBe('email');
    await api().post('/api/v1/tutors').set(as(student)).send(tutorBody).expect(403);
  });

  it('clears a phone number, and says what is wrong with one in plain words', async () => {
    const tutor = await createTutor();
    const patch = (body: object) =>
      api().patch(`/api/v1/tutors/${tutor.id}`).set(as(admin)).send(body);
    const refused = await patch({ phone: '12' }).expect(400);
    expect(refused.body).toMatchObject({
      field: 'phone',
      message: 'Phone must be at least 6 characters.',
    });
    expect((await patch({ phone: null }).expect(200)).body.data.user.phone).toBeNull();
  });

  it('refuses a bad time zone and slots that overlap or run backwards', async () => {
    const send = (body: object) =>
      api()
        .post('/api/v1/tutors')
        .set(as(admin))
        .send({ ...tutorBody, ...body });
    expect((await send({ timezone: 'Mars/Olympus' }).expect(400)).body.field).toBe('timezone');
    const backwards = [{ dayOfWeek: 1, startTime: '12:00', endTime: '09:00' }];
    expect((await send({ availability: backwards }).expect(400)).body.field).toBe('availability');
    const overlapping = [
      { dayOfWeek: 1, startTime: '09:00', endTime: '11:00' },
      { dayOfWeek: 1, startTime: '10:30', endTime: '12:00' },
    ];
    expect((await send({ availability: overlapping }).expect(400)).body.field).toBe('availability');
    await send({ availability: [{ dayOfWeek: 1, startTime: '9am', endTime: '10:00' }] }).expect(
      400,
    );
    // Nothing was created along the way.
    expect(await ctx.prisma.user.count({ where: { email: 'bisi@example.com' } })).toBe(0);
  });

  it('lists and finds tutors for admins, and shows a tutor their own record', async () => {
    const bisi = await createTutor();
    await createTutor({
      email: 'dayo@example.com',
      firstName: 'Dayo',
      lastName: 'Bello',
      status: 'ACTIVE',
    });
    const track = await ctx.prisma.track.create({
      data: { name: 'Cloud', description: 'x', status: TrackStatus.ACTIVE, syllabus: [] },
    });
    await ctx.prisma.trackTutor.create({ data: { trackId: track.id, tutorId: bisi.id } });

    const all = await api().get('/api/v1/tutors').set(as(admin)).expect(200);
    expect(all.body.pagination.total).toBe(2);
    const active = await api().get('/api/v1/tutors?status=ACTIVE').set(as(admin)).expect(200);
    expect(
      active.body.data.map((row: { user: { firstName: string } }) => row.user.firstName),
    ).toEqual(['Dayo']);
    const found = await api().get('/api/v1/tutors?search=security').set(as(admin)).expect(200);
    expect(found.body.data).toHaveLength(1);
    await api().get('/api/v1/tutors').set(as(student)).expect(403);

    // The tutor signs in and reads their own record by user id; nobody else's.
    await ctx.prisma.user.update({
      where: { id: bisi.user.id },
      data: {
        passwordHash: (await ctx.prisma.user.findUniqueOrThrow({ where: { id: admin.id } }))
          .passwordHash,
      },
    });
    const session = await login(ctx, 'bisi@example.com');
    const tutorToken = (session.body as { data: { token: string } }).data.token;
    const own = await api().get(`/api/v1/tutors/${bisi.user.id}`).set(auth(tutorToken)).expect(200);
    expect(own.body.data).toMatchObject({ id: bisi.id, tracks: [{ id: track.id, name: 'Cloud' }] });
    const other = all.body.data.find((row: { id: string }) => row.id !== bisi.id) as { id: string };
    await api().get(`/api/v1/tutors/${other.id}`).set(auth(tutorToken)).expect(404);
    await api().get(`/api/v1/tutors/${bisi.id}`).set(as(student)).expect(404);
    await api().get(`/api/v1/tutors/${MISSING}`).set(as(admin)).expect(404);

    // They may set their own week, but not change their profile or status.
    const week = await api()
      .patch(`/api/v1/tutors/${bisi.id}/availability`)
      .set(auth(tutorToken))
      .send({ availability: [{ dayOfWeek: 5, startTime: '10:00', endTime: '11:00' }] })
      .expect(200);
    expect(week.body.data.availability).toEqual([
      expect.objectContaining({ dayOfWeek: 5, startTime: '10:00', endTime: '11:00' }),
    ]);
    await api()
      .patch(`/api/v1/tutors/${other.id}/availability`)
      .set(auth(tutorToken))
      .send({ availability: [] })
      .expect(404);
    await api()
      .patch(`/api/v1/tutors/${bisi.id}`)
      .set(auth(tutorToken))
      .send({ status: 'ACTIVE' })
      .expect(403);
  });

  it('changes a tutor’s profile and keeps the account in step with their status', async () => {
    const tutor = await createTutor();
    const res = await api()
      .patch(`/api/v1/tutors/${tutor.id}`)
      .set(as(admin))
      .send({
        firstName: 'Bisola',
        email: 'bisola@example.com',
        bio: 'Ten years in SOCs',
        specialties: [],
      })
      .expect(200);
    expect(res.body.data).toMatchObject({
      bio: 'Ten years in SOCs',
      specialties: [],
      user: { firstName: 'Bisola', lastName: 'Okafor', email: 'bisola@example.com' },
    });
    const clash = await api()
      .patch(`/api/v1/tutors/${tutor.id}`)
      .set(as(admin))
      .send({ email: student.email })
      .expect(409);
    expect(clash.body.field).toBe('email');

    const archived = await api()
      .patch(`/api/v1/tutors/${tutor.id}`)
      .set(as(admin))
      .send({ status: 'ARCHIVED' })
      .expect(200);
    expect(archived.body.data).toMatchObject({ status: 'ARCHIVED', user: { status: 'INACTIVE' } });
    const back = await api()
      .patch(`/api/v1/tutors/${tutor.id}`)
      .set(as(admin))
      .send({ status: 'ACTIVE' })
      .expect(200);
    expect(back.body.data.user.status).toBe(UserStatus.ACTIVE);
    await api().patch(`/api/v1/tutors/${MISSING}`).set(as(admin)).send({ bio: 'x' }).expect(404);
  });

  it('does not let an admin edit an admin’s account through a tutor record', async () => {
    const tutor = await createTutor();
    // The tutor record stays when its account is promoted.
    await ctx.prisma.user.update({ where: { id: tutor.user.id }, data: { role: Role.ADMIN } });
    const refused = await api()
      .patch(`/api/v1/tutors/${tutor.id}`)
      .set(as(admin))
      .send({ email: 'someone-else@example.com' })
      .expect(403);
    expect(refused.body.message).toBe('Only the super admin can change an admin account.');
    await api()
      .patch(`/api/v1/tutors/${tutor.id}`)
      .set(as(admin))
      .send({ firstName: 'Renamed' })
      .expect(403);
    const account = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: tutor.user.id },
      include: { profile: true },
    });
    expect(account.email).toBe('bisi@example.com');
    expect(account.profile?.firstName).toBe('Bisi');

    const owner = await createUser(ctx, Role.SUPER_ADMIN);
    await api()
      .patch(`/api/v1/tutors/${tutor.id}`)
      .set(as(owner))
      .send({ email: 'bisi.okafor@example.com' })
      .expect(200);
  });

  it('keeps a tutor’s documents, with a category and an expiry', async () => {
    const tutor = await createTutor();
    const file = {
      fileName: 'nda.pdf',
      contentType: 'application/pdf',
      base64Data: PDF,
      category: 'NDA',
      expiresAt: '2028-01-01',
    };
    const uploaded = await api()
      .post(`/api/v1/tutors/${tutor.id}/documents`)
      .set(as(admin))
      .send(file)
      .expect(200);
    const [document] = uploaded.body.data.documents as { id: string; fileKey: string }[];
    expect(document).toMatchObject({
      category: 'NDA',
      expiresAt: '2028-01-01T00:00:00.000Z',
      fileType: 'application/pdf',
      url: expect.stringContaining('memory://files/tutors/'),
    });
    expect(storage.files.has(document.fileKey)).toBe(true);
    await api()
      .post(`/api/v1/tutors/${tutor.id}/documents`)
      .set(as(admin))
      .send({ ...file, contentType: 'image/png' })
      .expect(400);
    await api()
      .post(`/api/v1/tutors/${tutor.id}/documents`)
      .set(as(student))
      .send(file)
      .expect(403);

    await api()
      .delete(`/api/v1/tutors/${tutor.id}/documents/${document.id}`)
      .set(as(student))
      .expect(403);
    await api()
      .delete(`/api/v1/tutors/${tutor.id}/documents/${MISSING}`)
      .set(as(admin))
      .expect(404);
    const removed = await api()
      .delete(`/api/v1/tutors/${tutor.id}/documents/${document.id}`)
      .set(as(admin))
      .expect(200);
    expect(removed.body.data.documents).toEqual([]);
    expect(storage.files.has(document.fileKey)).toBe(false);
  });
});
