import request from 'supertest';
import { CohortStatus, Role, UserStatus } from '../src/generated/prisma/enums';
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
} from './helpers/test-app';

const NEW_PASSWORD = 'BrandNewPass99!';

function resetTokenFrom(url: string): string {
  return new URL(url).searchParams.get('token') as string;
}

describe('Auth', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => resetState(ctx));

  describe('sign-in', () => {
    it('returns the token pair and user in the portal envelope, with no personal data in the token', async () => {
      const user = await insertUser(ctx, Role.ADMIN, { email: 'kemi@example.com' });
      const res = await login(ctx, 'kemi@example.com');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        success: true,
        data: {
          token: expect.any(String),
          refreshToken: expect.any(String),
          tokenExpiresIn: 900,
          refreshTokenExpiresIn: 12 * 3600,
          user: {
            id: user.id,
            email: 'kemi@example.com',
            role: 'ADMIN',
            status: 'ACTIVE',
            firstName: 'Kemi',
            lastName: 'Adebayo',
            roleStatus: null,
            roleProfileId: null,
          },
        },
      });
      const [header, payload] = (res.body.data.token as string)
        .split('.')
        .slice(0, 2)
        .map((p) => JSON.parse(Buffer.from(p, 'base64url').toString()) as Record<string, unknown>);
      expect(header).toMatchObject({ alg: 'ES256', kid: expect.any(String) });
      expect(payload).toMatchObject({ sub: user.id, role: 'ADMIN', sid: expect.any(String) });
      expect(JSON.stringify(payload)).not.toContain('kemi@');

      const me = await request(ctx.http)
        .get('/api/v1/auth/me')
        .set(auth(res.body.data.token as string))
        .expect(200);
      expect(me.body.data).toMatchObject({ id: user.id, email: 'kemi@example.com' });

      const jwks = await request(ctx.http).get('/.well-known/jwks.json').expect(200);
      expect(jwks.body.keys[0]).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256' });
    });

    it('matches the email whatever its case', async () => {
      await insertUser(ctx, Role.ADMIN, { email: 'Kemi.Adebayo@Example.com' });
      const res = await login(ctx, 'kemi.adebayo@example.com');
      expect(res.status).toBe(200);
    });

    it('accepts a bcrypt hash from the old API once, then stores argon2id', async () => {
      const user = await insertUser(ctx, Role.ADMIN, { bcrypt: true });
      const before = await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(before.passwordHash.startsWith('$2')).toBe(true);
      expect((await login(ctx, user.email)).status).toBe(200);
      const after = await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(after.passwordHash.startsWith('$argon2id$')).toBe(true);
      expect(after.lastLogin).not.toBeNull();
      expect((await login(ctx, user.email)).status).toBe(200);
    });

    it('gives the same generic error for an unknown email and a wrong password', async () => {
      await insertUser(ctx, Role.ADMIN, { email: 'kemi@example.com' });
      const a = await login(ctx, 'kemi@example.com', 'wrong-pass-1');
      const b = await login(ctx, 'nobody@example.com', 'wrong-pass-1');
      expect(a.status).toBe(401);
      expect(b.status).toBe(401);
      expect(a.body).toMatchObject({ success: false, code: 'INVALID_CREDENTIALS' });
      expect(b.body.message).toBe(a.body.message);
      expect(a.body.requestId).toEqual(expect.any(String));
    });

    it('reports field errors for a malformed request', async () => {
      const res = await request(ctx.http).post('/api/v1/auth/login').send({ email: 'nope' });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'VALIDATION_FAILED', field: 'email' });
      expect(res.body.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'password' })]),
      );
    });

    it('refuses a student whose admission is not yet accepted, only after the password checks out', async () => {
      const student = await insertUser(ctx, Role.STUDENT, { withoutStudentRecord: true });
      const wrong = await login(ctx, student.email, 'wrong-pass-1');
      expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
      const right = await login(ctx, student.email);
      expect(right.status).toBe(403);
      expect(right.body.code).toBe('ACCOUNT_NOT_ACTIVE');
    });

    it('returns the student status and id for an enrolled student', async () => {
      const student = await insertUser(ctx, Role.STUDENT);
      const res = await login(ctx, student.email);
      const record = await ctx.prisma.student.findUniqueOrThrow({ where: { userId: student.id } });
      expect(res.body.data.user).toMatchObject({
        roleStatus: 'ENROLLED',
        roleProfileId: record.id,
      });
    });

    it('refuses pending and inactive accounts', async () => {
      const pending = await insertUser(ctx, Role.ADMIN, { status: UserStatus.PENDING });
      const inactive = await insertUser(ctx, Role.ADMIN, { status: UserStatus.INACTIVE });
      expect((await login(ctx, pending.email)).body.code).toBe('ACCOUNT_NOT_ACTIVE');
      expect((await login(ctx, inactive.email)).body.code).toBe('ACCOUNT_NOT_ACTIVE');
    });
  });

  describe('lockout', () => {
    it('warns when two attempts are left, locks on the fifth failure and emails the user', async () => {
      const user = await insertUser(ctx, Role.ADMIN, { email: 'kemi@example.com' });
      const messages: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        const res = await login(ctx, user.email, `wrong-pass-${i}`);
        messages.push(`${res.status} ${res.body.message as string}`);
      }
      expect(messages[0]).toBe('401 Email or password is incorrect.');
      expect(messages[2]).toContain('2 attempts left');
      expect(messages[3]).toContain('1 attempt left');
      expect(messages[4]).toMatch(/^423 /);

      const locked = await login(ctx, user.email);
      expect(locked.status).toBe(423);
      expect(locked.body.code).toBe('ACCOUNT_LOCKED');
      const email = await lastEmailTo(ctx, user.email);
      expect(email?.templateKey).toBe('account-locked');
    });

    it('ends the sessions of an account that gets locked', async () => {
      const user = await createUser(ctx, Role.ADMIN);
      for (let i = 0; i < 5; i += 1) await login(ctx, user.email, `wrong-pass-${i}`);
      await request(ctx.http).get('/api/v1/auth/me').set(auth(user.token)).expect(401);
    });

    it('does not count failures against a pending account, so a reset cannot activate it', async () => {
      const pending = await insertUser(ctx, Role.STUDENT, { status: UserStatus.PENDING });
      for (let i = 0; i < 6; i += 1) await login(ctx, pending.email, `wrong-pass-${i}`);
      const row = await ctx.prisma.user.findUniqueOrThrow({ where: { id: pending.id } });
      expect(row.status).toBe('PENDING');
      expect(row.failedLoginAttempts).toBe(0);
    });

    it('unlocks through a password reset', async () => {
      const user = await insertUser(ctx, Role.ADMIN);
      for (let i = 0; i < 5; i += 1) await login(ctx, user.email, `wrong-pass-${i}`);
      await request(ctx.http)
        .post('/api/v1/auth/forgot-password')
        .send({ email: user.email })
        .expect(200);
      const email = await lastEmailTo(ctx, user.email);
      expect(email?.templateKey).toBe('password-reset');
      const token = resetTokenFrom(email!.payload.data.PasswordResetUrl);
      await request(ctx.http)
        .post('/api/v1/auth/reset-password')
        .send({ token, password: NEW_PASSWORD })
        .expect(200);
      expect((await login(ctx, user.email, NEW_PASSWORD)).status).toBe(200);
      const row = await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(row).toMatchObject({ status: 'ACTIVE', failedLoginAttempts: 0, lockedAt: null });
    });
  });

  describe('sessions', () => {
    it('rotates the refresh token and ends the whole family when an old one is replayed', async () => {
      const user = await createUser(ctx, Role.ADMIN);
      const first = await request(ctx.http)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: user.refreshToken })
        .expect(200);
      expect(first.body.data).toMatchObject({
        token: expect.any(String),
        refreshToken: expect.any(String),
      });
      expect(first.body.data.refreshToken).not.toBe(user.refreshToken);
      await request(ctx.http)
        .get('/api/v1/auth/me')
        .set(auth(first.body.data.token as string))
        .expect(200);

      // The first refresh token was already used: replaying it is treated as theft.
      await request(ctx.http)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: user.refreshToken })
        .expect(401);
      await request(ctx.http)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: first.body.data.refreshToken as string })
        .expect(401);
      await request(ctx.http)
        .get('/api/v1/auth/me')
        .set(auth(first.body.data.token as string))
        .expect(401);
    });

    it('expires an unused refresh token after the idle window', async () => {
      const user = await createUser(ctx, Role.ADMIN);
      ctx.clock.advance(13 * 3_600_000);
      await request(ctx.http)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: user.refreshToken })
        .expect(401);
    });

    it('ends the session on logout, for the access token and the refresh token', async () => {
      const user = await createUser(ctx, Role.TRAINER);
      const out = await request(ctx.http)
        .post('/api/v1/auth/logout')
        .set(auth(user.token))
        .send({ refreshToken: user.refreshToken })
        .expect(200);
      expect(out.body).toEqual({ success: true, data: { message: 'Logged out successfully' } });
      await request(ctx.http).get('/api/v1/auth/me').set(auth(user.token)).expect(401);
      await request(ctx.http)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: user.refreshToken })
        .expect(401);
    });

    it('rejects a deactivated user on the next request', async () => {
      const user = await createUser(ctx, Role.ADMIN);
      await ctx.prisma.user.update({
        where: { id: user.id },
        data: { status: UserStatus.INACTIVE },
      });
      await ctx.redis.flushdb(); // drop the 30-second session cache
      await request(ctx.http).get('/api/v1/auth/me').set(auth(user.token)).expect(401);
    });

    it('rejects requests without a token or with a forged one', async () => {
      await request(ctx.http).get('/api/v1/auth/me').expect(401);
      await request(ctx.http).get('/api/v1/auth/me').set(auth('not.a.token')).expect(401);
    });
  });

  describe('password reset', () => {
    it('answers the same way whether or not the email exists', async () => {
      const known = await insertUser(ctx, Role.ADMIN);
      const a = await request(ctx.http)
        .post('/api/v1/auth/forgot-password')
        .send({ email: known.email })
        .expect(200);
      const b = await request(ctx.http)
        .post('/api/v1/auth/forgot-password')
        .send({ email: 'nobody@example.com' })
        .expect(200);
      expect(a.body).toEqual(b.body);
      expect(await lastEmailTo(ctx, 'nobody@example.com')).toBeNull();
    });

    it('sets the password once, ends existing sessions and rejects a reused or weak link', async () => {
      const user = await createUser(ctx, Role.ADMIN);
      await request(ctx.http).post('/api/v1/auth/forgot-password').send({ email: user.email });
      const email = await lastEmailTo(ctx, user.email);
      expect(email!.payload.data.PasswordResetUrl).toMatch(
        /^https:\/\/portal\.test\/reset-password\?token=/,
      );
      const token = resetTokenFrom(email!.payload.data.PasswordResetUrl);

      const weak = await request(ctx.http)
        .post('/api/v1/auth/reset-password')
        .send({ token, password: 'short' });
      expect(weak.status).toBe(400);
      expect(weak.body.field).toBe('password');

      const breached = await request(ctx.http)
        .post('/api/v1/auth/reset-password')
        .send({ token, password: 'Password1234!' });
      expect(breached.body.code).toBe('PASSWORD_BREACHED');

      await request(ctx.http)
        .post('/api/v1/auth/reset-password')
        .send({ token, password: NEW_PASSWORD })
        .expect(200);
      await request(ctx.http).get('/api/v1/auth/me').set(auth(user.token)).expect(401);
      expect((await login(ctx, user.email, PASSWORD)).status).toBe(401);
      expect((await login(ctx, user.email, NEW_PASSWORD)).status).toBe(200);

      const again = await request(ctx.http)
        .post('/api/v1/auth/reset-password')
        .send({ token, password: 'AnotherPass77!' });
      expect(again.status).toBe(400);
      expect(again.body.code).toBe('LINK_INVALID');
    });

    it('rejects an expired link', async () => {
      const user = await insertUser(ctx, Role.ADMIN);
      await request(ctx.http).post('/api/v1/auth/forgot-password').send({ email: user.email });
      const email = await lastEmailTo(ctx, user.email);
      const token = resetTokenFrom(email!.payload.data.PasswordResetUrl);
      ctx.clock.advance(61 * 60_000);
      const res = await request(ctx.http)
        .post('/api/v1/auth/reset-password')
        .send({ token, password: NEW_PASSWORD });
      expect(res.body.code).toBe('LINK_INVALID');
    });
  });

  describe('Google sign-in', () => {
    it('signs in an existing user by the verified Google email', async () => {
      const user = await insertUser(ctx, Role.TUTOR, { email: 'tutor@example.com' });
      const res = await request(ctx.http)
        .post('/api/v1/auth/google-login')
        .send({ idToken: 'google:tutor@example.com' })
        .expect(200);
      expect(res.body.data.user.id).toBe(user.id);
    });

    it('rejects an unverifiable token and an email without an account', async () => {
      await request(ctx.http)
        .post('/api/v1/auth/google-login')
        .send({ idToken: 'forged' })
        .expect(500);
      const res = await request(ctx.http)
        .post('/api/v1/auth/google-login')
        .send({ idToken: 'google:stranger@example.com' });
      expect(res.status).toBe(404);
    });
  });

  describe('Microsoft sign-in', () => {
    it('signs in an existing user by a verified Microsoft address', async () => {
      const user = await insertUser(ctx, Role.ADMIN, { email: 'admin@example.com' });
      const res = await request(ctx.http)
        .post('/api/v1/auth/microsoft-login')
        .send({ idToken: 'microsoft:admin@example.com' })
        .expect(200);
      expect(res.body.data.user.id).toBe(user.id);
      expect(res.body.data.token).toEqual(expect.any(String));
    });

    it('falls back to the sign-in name when the mail address has no account', async () => {
      const user = await insertUser(ctx, Role.TUTOR, { email: 'tutor@example.com' });
      const res = await request(ctx.http)
        .post('/api/v1/auth/microsoft-login')
        .send({ idToken: 'microsoft:alias@example.com,Tutor@Example.com' })
        .expect(200);
      expect(res.body.data.user.id).toBe(user.id);
    });

    it('rejects an address without an account and an account that may not sign in', async () => {
      const stranger = await request(ctx.http)
        .post('/api/v1/auth/microsoft-login')
        .send({ idToken: 'microsoft:stranger@example.com' });
      expect(stranger.status).toBe(404);
      expect(stranger.body.message).toContain('Microsoft');

      await insertUser(ctx, Role.TUTOR, { email: 'gone@example.com', status: 'INACTIVE' });
      const inactive = await request(ctx.http)
        .post('/api/v1/auth/microsoft-login')
        .send({ idToken: 'microsoft:gone@example.com' });
      expect(inactive.status).toBeGreaterThanOrEqual(400);
      expect(inactive.body.data?.token).toBeUndefined();
    });
  });

  describe('applicant registration', () => {
    async function openCohort(overrides: Record<string, unknown> = {}) {
      const form = await ctx.prisma.applicationForm.create({
        data: { name: 'Cohort 5 form', fields: [] },
      });
      const cohort = await ctx.prisma.cohort.create({
        data: {
          name: 'Cohort 5',
          description: 'Software engineering',
          startDate: new Date('2027-03-01'),
          endDate: new Date('2027-09-01'),
          maxStudents: 50,
          status: CohortStatus.ACTIVE,
          acceptingApplications: true,
          applicationFormId: form.id,
          ...overrides,
        },
      });
      return { form, cohort };
    }

    it('says so when no cohort is accepting applications', async () => {
      const res = await request(ctx.http)
        .post('/api/v1/auth/register-applicant')
        .send({ email: 'ada@example.com', password: PASSWORD });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('APPLICATIONS_CLOSED');
    });

    it('respects the application window', async () => {
      await openCohort({ applicationEndAt: new Date('2027-01-01') });
      const res = await request(ctx.http)
        .post('/api/v1/auth/register-applicant')
        .send({ email: 'ada@example.com', password: PASSWORD });
      expect(res.body.message).toBe('Applications for the current cohort have closed.');
    });

    it('creates a pending account, emails the form link, and verifies then consumes the link', async () => {
      const { form, cohort } = await openCohort();
      const res = await request(ctx.http)
        .post('/api/v1/auth/register-applicant')
        .send({ email: 'Ada@Example.com', password: PASSWORD })
        .expect(200);
      expect(res.body.data).toMatchObject({ formId: form.id, cohortId: cohort.id });
      const user = await ctx.prisma.user.findFirstOrThrow({ where: { email: 'ada@example.com' } });
      expect(user).toMatchObject({ role: 'STUDENT', status: 'PENDING' });
      expect(user.passwordHash.startsWith('$argon2id$')).toBe(true);
      // A pending applicant cannot sign in to the portal yet.
      expect((await login(ctx, 'ada@example.com')).status).toBe(403);

      const email = await lastEmailTo(ctx, 'ada@example.com');
      expect(email?.templateKey).toBe('complete-application');
      const link = new URL(email!.payload.data.ApplicationFormUrl);
      expect(link.pathname).toBe(`/apply/${form.id}`);
      expect(link.searchParams.get('cohortId')).toBe(cohort.id);
      const nonceToken = link.searchParams.get('nonceToken') as string;
      expect(nonceToken).toBe(res.body.data.nonceToken);

      const verified = await request(ctx.http)
        .post('/api/v1/auth/verify-nonce')
        .send({ nonceToken })
        .expect(200);
      expect(verified.body.data).toEqual({
        email: 'ada@example.com',
        userId: user.id,
        cohortId: cohort.id,
        formId: form.id,
      });

      await request(ctx.http).post('/api/v1/auth/consume-nonce').send({ nonceToken }).expect(200);
      await request(ctx.http).post('/api/v1/auth/consume-nonce').send({ nonceToken }).expect(400);
      await request(ctx.http).post('/api/v1/auth/verify-nonce').send({ nonceToken }).expect(400);
    });

    it('refuses a second application to the same cohort', async () => {
      const { form, cohort } = await openCohort();
      await request(ctx.http)
        .post('/api/v1/auth/register-applicant')
        .send({ email: 'ada@example.com', password: PASSWORD })
        .expect(200);
      await ctx.prisma.application.create({
        data: {
          applicantEmail: 'ada@example.com',
          firstName: 'Ada',
          lastName: 'Obi',
          cohortId: cohort.id,
          applicationFormId: form.id,
        },
      });
      const res = await request(ctx.http)
        .post('/api/v1/auth/register-applicant')
        .send({ email: 'ada@example.com', password: PASSWORD });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ALREADY_APPLIED');
    });
  });
});
