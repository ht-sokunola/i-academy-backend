import request from 'supertest';
import { MemoryObjectStorage } from '../src/core/storage/memory-object-storage';
import { ObjectStorage } from '../src/core/storage/object-storage';
import { Role, UserStatus } from '../src/generated/prisma/enums';
import {
  auth,
  createTestApp,
  createUser,
  insertUser,
  lastEmailTo,
  login,
  PASSWORD,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';
import { emailFaults } from './helpers/email-slots';

// A 1×1 transparent PNG.
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('Users', () => {
  let ctx: TestContext;
  let storage: MemoryObjectStorage;
  let superAdmin: TestUser;
  let admin: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    storage = ctx.app.get<MemoryObjectStorage>(ObjectStorage);
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    await resetState(ctx);
    storage.files.clear();
    superAdmin = await createUser(ctx, Role.SUPER_ADMIN, 'owner@example.com');
    admin = await createUser(ctx, Role.ADMIN, 'admin@example.com');
  });

  const api = () => request(ctx.http);

  describe('access', () => {
    it('lists roles without signing in', async () => {
      const res = await api().get('/api/v1/users/roles').expect(200);
      expect(res.body.data).toContainEqual({ role: 'SUPER_ADMIN', key: 'super_admin' });
      expect(res.body.data).toHaveLength(5);
    });

    it('keeps the user list and user records to admins', async () => {
      const student = await createUser(ctx, Role.STUDENT);
      const trainer = await createUser(ctx, Role.TRAINER);
      for (const user of [student, trainer]) {
        await api().get('/api/v1/users').set(auth(user.token)).expect(403);
        await api().get(`/api/v1/users/${admin.id}`).set(auth(user.token)).expect(403);
      }
      await api().get('/api/v1/users').expect(401);
      await api().get('/api/v1/users').set(auth(admin.token)).expect(200);
      const one = await api().get(`/api/v1/users/${admin.id}`).set(auth(admin.token)).expect(200);
      expect(one.body.data).toMatchObject({ id: admin.id, email: admin.email });
    });

    it('lets an admin add a trainer, who is emailed a link to choose a password', async () => {
      const add = (body: object) => api().post('/api/v1/users').set(auth(admin.token)).send(body);
      const trainer = { email: 'trainer.new@example.com', role: 'TRAINER', firstName: 'Ada' };
      expect((await add({ ...trainer, password: 'Chosen#Pass2031' })).status).toBe(403);
      for (const role of ['ADMIN', 'SUPER_ADMIN', 'STUDENT', 'TUTOR']) {
        expect((await add({ ...trainer, role })).status).toBe(403);
      }
      const made = await add(trainer).expect(201);
      expect(made.body.data).toMatchObject({ role: 'TRAINER', email: trainer.email });
      expect(await ctx.prisma.tutor.count({ where: { userId: made.body.data.id } })).toBe(1);
      const email = await ctx.prisma.emailOutbox.findFirst({ where: { toEmail: trainer.email } });
      expect(email?.templateKey).toBe('user-invitation');
    });

    it('keeps creating, editing, role changes and deactivation to the super admin', async () => {
      const target = await insertUser(ctx, Role.TUTOR);
      const body = { email: 'new@example.com', role: 'TUTOR' };
      await api().post('/api/v1/users').set(auth(admin.token)).send(body).expect(403);
      await api()
        .patch(`/api/v1/users/${target.id}`)
        .set(auth(admin.token))
        .send({ firstName: 'X' })
        .expect(403);
      await api()
        .patch(`/api/v1/users/${target.id}/role`)
        .set(auth(admin.token))
        .send({ role: 'ADMIN' })
        .expect(403);
      await api().delete(`/api/v1/users/${target.id}`).set(auth(admin.token)).expect(403);
    });

    it('lets anyone read their own record', async () => {
      const student = await createUser(ctx, Role.STUDENT, 'ada@example.com');
      const res = await api().get('/api/v1/users/me').set(auth(student.token)).expect(200);
      expect(res.body.data).toMatchObject({
        id: student.id,
        email: 'ada@example.com',
        role: 'STUDENT',
        firstName: 'Kemi',
        lastName: 'Adebayo',
        avatarUrl: null,
        profile: {},
      });
      expect(res.body.data.passwordHash).toBeUndefined();
    });

    it('answers 400 for a malformed id and 404 for an unknown one', async () => {
      await api().get('/api/v1/users/not-an-id').set(auth(admin.token)).expect(400);
      await api()
        .get('/api/v1/users/7b0e4a52-5f0f-4a39-9c59-0d0f0b4f1a11')
        .set(auth(admin.token))
        .expect(404);
    });
  });

  describe('list', () => {
    it('pages, filters and searches, with counts per status', async () => {
      await insertUser(ctx, Role.TUTOR, { email: 'tunde@example.com', firstName: 'Tunde' });
      await insertUser(ctx, Role.TUTOR, { email: 'zainab@example.com', firstName: 'Zainab' });
      await insertUser(ctx, Role.TUTOR, {
        email: 'idle@example.com',
        status: UserStatus.INACTIVE,
      });
      await insertUser(ctx, Role.STUDENT, { status: UserStatus.PENDING });

      const all = await api().get('/api/v1/users?limit=2').set(auth(admin.token)).expect(200);
      expect(all.body.data).toHaveLength(2);
      expect(all.body.pagination).toEqual({ page: 1, limit: 2, total: 6, totalPages: 3 });
      expect(all.body.counts).toEqual({ active: 4, inactive: 1, pending: 1 });

      const tutors = await api()
        .get('/api/v1/users?role=TUTOR&status=ACTIVE')
        .set(auth(admin.token))
        .expect(200);
      expect(tutors.body.pagination.total).toBe(2);
      // Counts describe the role and search, whichever status tab is open.
      expect(tutors.body.counts).toEqual({ active: 2, inactive: 1, pending: 0 });

      const found = await api().get('/api/v1/users?search=ZAIN').set(auth(admin.token)).expect(200);
      expect(found.body.data.map((u: { email: string }) => u.email)).toEqual([
        'zainab@example.com',
      ]);

      await api().get('/api/v1/users?limit=500').set(auth(admin.token)).expect(400);
      await api().get('/api/v1/users?role=WIZARD').set(auth(admin.token)).expect(400);
    });
  });

  describe('create', () => {
    it('creates a tutor without a password and emails a set-up link that works', async () => {
      const res = await api()
        .post('/api/v1/users')
        .set(auth(superAdmin.token))
        .send({ email: 'Tunde@Example.com', role: 'TUTOR', firstName: 'Tunde', phone: '0803' })
        .expect(201);
      expect(res.body.data).toMatchObject({
        email: 'tunde@example.com',
        role: 'TUTOR',
        status: 'ACTIVE',
        firstName: 'Tunde',
        lastName: '',
        profile: { phone: '0803' },
      });
      // A tutor made here is on the tutors list, like one made through the tutors screen.
      const tutors = await api().get('/api/v1/tutors').set(auth(superAdmin.token)).expect(200);
      expect(JSON.stringify(tutors.body.data)).toContain('tunde@example.com');
      // No password yet: nothing signs in.
      expect((await login(ctx, 'tunde@example.com', PASSWORD)).status).toBe(401);

      const email = await lastEmailTo(ctx, 'tunde@example.com');
      expect(email?.templateKey).toBe('user-invitation');
      expect(email?.payload.data.Name).toBe('Tunde');
      const token = new URL(email!.payload.data.SetupUrl).searchParams.get('token');
      await api()
        .post('/api/v1/auth/reset-password')
        .send({ token, password: PASSWORD })
        .expect(200);
      expect((await login(ctx, 'tunde@example.com', PASSWORD)).status).toBe(200);
    });

    it('accepts a password from the form, and holds it to the password rules', async () => {
      const weak = await api()
        .post('/api/v1/users')
        .set(auth(superAdmin.token))
        .send({ email: 'a@example.com', role: 'ADMIN', password: 'password' });
      expect(weak.status).toBe(400);
      expect(weak.body.field).toBe('password');
      await api()
        .post('/api/v1/users')
        .set(auth(superAdmin.token))
        .send({ email: 'a@example.com', role: 'ADMIN', password: PASSWORD })
        .expect(201);
      expect((await login(ctx, 'a@example.com', PASSWORD)).status).toBe(200);
    });

    it('does not invite a student', async () => {
      await api()
        .post('/api/v1/users')
        .set(auth(superAdmin.token))
        .send({ email: 'stu@example.com', role: 'STUDENT', password: PASSWORD })
        .expect(201);
      expect(await lastEmailTo(ctx, 'stu@example.com')).toBeNull();
    });

    it('refuses a duplicate email (any case) and a second super admin', async () => {
      const dup = await api()
        .post('/api/v1/users')
        .set(auth(superAdmin.token))
        .send({ email: 'ADMIN@example.com', role: 'TUTOR' });
      expect(dup.status).toBe(409);
      expect(dup.body).toMatchObject({ code: 'CONFLICT', field: 'email' });
      const second = await api()
        .post('/api/v1/users')
        .set(auth(superAdmin.token))
        .send({ email: 'other@example.com', role: 'SUPER_ADMIN' });
      expect(second.status).toBe(409);
      expect(second.body.message).toBe('A super admin already exists on this platform');
    });
  });

  describe('update', () => {
    it('changes names, phone and email', async () => {
      const target = await insertUser(ctx, Role.TUTOR, { email: 'old@example.com' });
      const res = await api()
        .patch(`/api/v1/users/${target.id}`)
        .set(auth(superAdmin.token))
        .send({ firstName: 'Ngozi', phone: '0805', email: 'new@example.com' })
        .expect(200);
      expect(res.body.data).toMatchObject({
        email: 'new@example.com',
        firstName: 'Ngozi',
        lastName: 'Adebayo',
        profile: { phone: '0805' },
      });
      const cleared = await api()
        .patch(`/api/v1/users/${target.id}`)
        .set(auth(superAdmin.token))
        .send({ phone: null })
        .expect(200);
      expect(cleared.body.data.profile).toEqual({});
      await api()
        .patch(`/api/v1/users/${target.id}`)
        .set(auth(superAdmin.token))
        .send({ email: 'admin@example.com' })
        .expect(409);
    });

    it('signs the user out when their password or role is changed', async () => {
      const tutor = await createUser(ctx, Role.TUTOR);
      await api()
        .patch(`/api/v1/users/${tutor.id}`)
        .set(auth(superAdmin.token))
        .send({ password: 'BrandNewPass99!' })
        .expect(200);
      await api().get('/api/v1/auth/me').set(auth(tutor.token)).expect(401);
      const again = await login(ctx, tutor.email, 'BrandNewPass99!');
      expect(again.status).toBe(200);

      const role = await api()
        .patch(`/api/v1/users/${tutor.id}/role`)
        .set(auth(superAdmin.token))
        .send({ role: 'TRAINER' })
        .expect(200);
      expect(role.body.data.role).toBe('TRAINER');
      await api()
        .get('/api/v1/auth/me')
        .set(auth(again.body.data.token as string))
        .expect(401);
    });

    it('stops the super admin changing their own role or status', async () => {
      const role = await api()
        .patch(`/api/v1/users/${superAdmin.id}/role`)
        .set(auth(superAdmin.token))
        .send({ role: 'ADMIN' });
      expect(role.status).toBe(403);
      await api()
        .patch(`/api/v1/users/${superAdmin.id}`)
        .set(auth(superAdmin.token))
        .send({ status: 'INACTIVE' })
        .expect(403);
      await api().delete(`/api/v1/users/${superAdmin.id}`).set(auth(superAdmin.token)).expect(403);
      // Their own name is still theirs to change.
      await api()
        .patch(`/api/v1/users/${superAdmin.id}`)
        .set(auth(superAdmin.token))
        .send({ firstName: 'Owner' })
        .expect(200);
      await api().get('/api/v1/auth/me').set(auth(superAdmin.token)).expect(200);
    });

    it('refuses to promote a second super admin', async () => {
      await api()
        .patch(`/api/v1/users/${admin.id}/role`)
        .set(auth(superAdmin.token))
        .send({ role: 'SUPER_ADMIN' })
        .expect(409);
    });
  });

  describe('status', () => {
    it('lets an admin suspend a tutor, which ends their session, and re-activate them', async () => {
      const tutor = await createUser(ctx, Role.TUTOR);
      const res = await api()
        .patch(`/api/v1/users/${tutor.id}/status`)
        .set(auth(admin.token))
        .send({ status: 'SUSPENDED' })
        .expect(200);
      expect(res.body.data.status).toBe('SUSPENDED');
      await api().get('/api/v1/auth/me').set(auth(tutor.token)).expect(401);
      expect((await login(ctx, tutor.email)).status).toBe(403);
      await api()
        .patch(`/api/v1/users/${tutor.id}/status`)
        .set(auth(admin.token))
        .send({ status: 'ACTIVE' })
        .expect(200);
      expect((await login(ctx, tutor.email)).status).toBe(200);
    });

    it('stops an admin changing an admin, the super admin or themselves', async () => {
      const otherAdmin = await insertUser(ctx, Role.ADMIN);
      for (const id of [otherAdmin.id, superAdmin.id, admin.id]) {
        await api()
          .patch(`/api/v1/users/${id}/status`)
          .set(auth(admin.token))
          .send({ status: 'INACTIVE' })
          .expect(403);
      }
      await api()
        .patch(`/api/v1/users/${otherAdmin.id}/status`)
        .set(auth(superAdmin.token))
        .send({ status: 'INACTIVE' })
        .expect(200);
    });

    it('lets anyone signed in change their own phone number, and nothing else', async () => {
      const student = await createUser(ctx, Role.STUDENT);
      for (const person of [admin, student]) {
        const change = (body: object) =>
          api().patch('/api/v1/users/me').set(auth(person.token)).send(body);
        const saved = await change({ phone: '+2348010000999' }).expect(200);
        expect(saved.body.data).toMatchObject({
          id: person.id,
          profile: { phone: '+2348010000999' },
        });
        const short = await change({ phone: '12' }).expect(400);
        expect(short.body).toMatchObject({ field: 'phone' });
        await change({ phone: '+2348010000999', role: 'SUPER_ADMIN' }).expect(400);
        const cleared = await change({ phone: null }).expect(200);
        expect(cleared.body.data.role).toBe(saved.body.data.role);
        expect(cleared.body.data.profile.phone).toBeUndefined();
      }
      await api().patch('/api/v1/users/me').send({ phone: '+2348010000999' }).expect(401);
    });

    it('deactivates rather than deletes', async () => {
      const tutor = await createUser(ctx, Role.TUTOR);
      const res = await api()
        .delete(`/api/v1/users/${tutor.id}`)
        .set(auth(superAdmin.token))
        .expect(200);
      expect(res.body.data).toMatchObject({ id: tutor.id, status: 'INACTIVE' });
      expect(await ctx.prisma.user.count({ where: { id: tutor.id } })).toBe(1);
      await api().get('/api/v1/auth/me').set(auth(tutor.token)).expect(401);
    });
  });

  describe('profile picture', () => {
    const upload = (id: string, token: string, body: Record<string, unknown> = {}) =>
      api()
        .post(`/api/v1/users/${id}/avatar`)
        .set(auth(token))
        .send({ fileName: 'me.png', contentType: 'image/png', base64Data: PNG, ...body });

    it('stores the picture, returns a signed link, replaces and removes it', async () => {
      const student = await createUser(ctx, Role.STUDENT);
      const first = await upload(student.id, student.token).expect(200);
      expect(first.body.data.avatarUrl).toMatch(
        new RegExp(`^memory://files/users/${student.id}/avatar/.+\\.png\\?expiresIn=900$`),
      );
      expect(storage.files.size).toBe(1);

      // A data URL from the browser's FileReader is accepted too; the old file is removed.
      await upload(student.id, student.token, {
        base64Data: `data:image/png;base64,${PNG}`,
      }).expect(200);
      expect(storage.files.size).toBe(1);

      const removed = await api()
        .delete(`/api/v1/users/${student.id}/avatar`)
        .set(auth(student.token))
        .expect(200);
      expect(removed.body.data.avatarUrl).toBeNull();
      expect(storage.files.size).toBe(0);
      await api().delete(`/api/v1/users/${student.id}/avatar`).set(auth(student.token)).expect(404);
    });

    it("stops a user changing someone else's picture, but lets an admin", async () => {
      const a = await createUser(ctx, Role.STUDENT);
      const b = await createUser(ctx, Role.STUDENT);
      await upload(b.id, a.token).expect(403);
      await api().delete(`/api/v1/users/${b.id}/avatar`).set(auth(a.token)).expect(403);
      await upload(b.id, admin.token).expect(200);
    });

    it("keeps an admin's and the super admin's picture to themselves and the super admin", async () => {
      const other = await createUser(ctx, Role.ADMIN, 'other.admin@example.com');
      const remove = (id: string, token: string) =>
        api().delete(`/api/v1/users/${id}/avatar`).set(auth(token));
      for (const target of [other, superAdmin]) {
        await upload(target.id, target.token).expect(200);
        await upload(target.id, admin.token).expect(403);
        await remove(target.id, admin.token).expect(403);
      }
      expect(storage.files.size).toBe(2);
      await upload(other.id, superAdmin.token).expect(200);
      await remove(other.id, other.token).expect(200);
    });

    it('rejects a file that is not the image it claims to be', async () => {
      const student = await createUser(ctx, Role.STUDENT);
      const fake = await upload(student.id, student.token, {
        base64Data: Buffer.from('<script>alert(1)</script>').toString('base64'),
      });
      expect(fake.status).toBe(400);
      expect(fake.body.message).toBe('The file does not match its type.');
      const wrongType = await upload(student.id, student.token, {
        contentType: 'image/svg+xml',
      });
      expect(wrongType.status).toBe(400);
      expect(wrongType.body.field).toBe('contentType');
      expect(storage.files.size).toBe(0);
    });

    it('accepts a file up to 5 MB and turns away a larger body', async () => {
      const student = await createUser(ctx, Role.STUDENT);
      const header = Buffer.from(PNG, 'base64').subarray(0, 8);
      const fourMb = Buffer.concat([header, Buffer.alloc(4 * 1024 * 1024)]).toString('base64');
      await upload(student.id, student.token, { base64Data: fourMb }).expect(200);
      const sixMb = Buffer.concat([header, Buffer.alloc(6 * 1024 * 1024)]).toString('base64');
      const tooBig = await upload(student.id, student.token, { base64Data: sixMb });
      expect([400, 413]).toContain(tooBig.status);
      // Other routes keep the small limit.
      const elsewhere = await api()
        .post('/api/v1/auth/login')
        .send({ email: 'a@example.com', password: 'x'.repeat(2 * 1024 * 1024) });
      expect(elsewhere.status).toBe(413);
    });
  });

  describe('invitation', () => {
    it('sends a fresh link and retires the earlier one', async () => {
      const created = await api()
        .post('/api/v1/users')
        .set(auth(superAdmin.token))
        .send({ email: 'tunde@example.com', role: 'TUTOR' })
        .expect(201);
      const first = await lastEmailTo(ctx, 'tunde@example.com');
      const firstToken = new URL(first!.payload.data.SetupUrl).searchParams.get('token');

      const res = await api()
        .post(`/api/v1/users/${created.body.data.id as string}/resend-invitation`)
        .set(auth(admin.token))
        .expect(200);
      expect(res.body.data.message).toBe('Invitation email resent successfully');
      const second = await lastEmailTo(ctx, 'tunde@example.com');
      const secondToken = new URL(second!.payload.data.SetupUrl).searchParams.get('token');
      expect(secondToken).not.toBe(firstToken);

      await api()
        .post('/api/v1/auth/reset-password')
        .send({ token: firstToken, password: PASSWORD })
        .expect(400);
      await api()
        .post('/api/v1/auth/reset-password')
        .send({ token: secondToken, password: PASSWORD })
        .expect(200);
    });

    it('retires a pending link when the email or password changes or the account is switched off', async () => {
      const pendingLink = async (email: string) => {
        const res = await api()
          .post('/api/v1/users')
          .set(auth(superAdmin.token))
          .send({ email, role: 'TUTOR', firstName: 'Tunde' })
          .expect(201);
        const sent = await lastEmailTo(ctx, email);
        const token = new URL(sent!.payload.data.SetupUrl).searchParams.get('token');
        return { id: res.body.data.id as string, token };
      };
      const useLink = (token: string | null) =>
        api().post('/api/v1/auth/reset-password').send({ token, password: PASSWORD });
      const change = (id: string, body: object) =>
        api().patch(`/api/v1/users/${id}`).set(auth(superAdmin.token)).send(body).expect(200);

      // Sent to the wrong address, then corrected: whoever got the first email holds no key.
      const mistyped = await pendingLink('tunde@exampel.com');
      await change(mistyped.id, { email: 'tunde@example.com' });
      expect((await useLink(mistyped.token)).status).toBe(400);
      expect((await login(ctx, 'tunde@example.com', PASSWORD)).status).toBe(401);

      const given = await pendingLink('ngozi@example.com');
      await change(given.id, { password: 'SetByTheOwner77!' });
      expect((await useLink(given.token)).status).toBe(400);

      const off = await pendingLink('femi@example.com');
      await api()
        .patch(`/api/v1/users/${off.id}/status`)
        .set(auth(admin.token))
        .send({ status: 'INACTIVE' })
        .expect(200);
      expect((await useLink(off.token)).status).toBe(400);

      // A change of name leaves the link alone.
      const renamed = await pendingLink('kola@example.com');
      await change(renamed.id, { firstName: 'Kolawole' });
      expect((await useLink(renamed.token)).status).toBe(200);
    });

    it("does not let an admin retire another admin's or the super admin's pending link", async () => {
      const other = await insertUser(ctx, Role.ADMIN, { email: 'other.admin@example.com' });
      const resend = (id: string, token: string) =>
        api().post(`/api/v1/users/${id}/resend-invitation`).set(auth(token));
      for (const target of [other, superAdmin]) {
        await api().post('/api/v1/auth/forgot-password').send({ email: target.email }).expect(200);
        await resend(target.id, admin.token).expect(403);
        const email = await lastEmailTo(ctx, target.email);
        expect(email?.templateKey).toBe('password-reset');
        const token = new URL(email!.payload.data.PasswordResetUrl).searchParams.get('token');
        await api()
          .post('/api/v1/auth/reset-password')
          .send({ token, password: PASSWORD })
          .expect(200);
      }
      const owner = await login(ctx, superAdmin.email);
      await resend(other.id, owner.body.data.token as string).expect(200);
      const invitation = await lastEmailTo(ctx, other.email);
      expect(invitation?.payload.data.LinkLifetime).toBe('48 hours');
      expect(emailFaults('user-invitation', invitation!.payload)).toEqual([]);
    });

    it('is for admins only and limited per user', async () => {
      const tutor = await createUser(ctx, Role.TUTOR);
      await api()
        .post(`/api/v1/users/${tutor.id}/resend-invitation`)
        .set(auth(tutor.token))
        .expect(403);
      const statuses: number[] = [];
      for (let i = 0; i < 6; i += 1) {
        const res = await api()
          .post(`/api/v1/users/${tutor.id}/resend-invitation`)
          .set(auth(admin.token));
        statuses.push(res.status);
      }
      expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    });
  });
});
