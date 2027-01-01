import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { ClsService } from 'nestjs-cls';
import request from 'supertest';
import { CLOCK } from '../src/core/clock/clock';
import { Role, UserStatus } from '../src/generated/prisma/enums';
import { EmailOutboxRepository } from '../src/modules/email/email-outbox.repository';
import { FirstSuperAdminModule } from '../src/modules/users/first-super-admin.module';
import {
  FirstSuperAdminRefusedError,
  FirstSuperAdminService,
  readEmailArgument,
} from '../src/modules/users/first-super-admin.service';
import {
  createTestApp,
  insertUser,
  lastEmailTo,
  login,
  PASSWORD,
  resetState,
  TestContext,
} from './helpers/test-app';

const EMAIL = 'ada.obi@example.com';
const SEEDED = 'superadmin@i-academy.com';

describe('first super admin command (e2e)', () => {
  let ctx: TestContext;
  let command: TestingModule;

  beforeAll(async () => {
    ctx = await createTestApp();
    command = await Test.createTestingModule({ imports: [FirstSuperAdminModule] })
      .overrideProvider(CLOCK)
      .useValue(ctx.clock)
      .compile();
    await command.init();
  });
  afterAll(async () => {
    await command.close();
    await ctx.app.close();
  });
  beforeEach(() => resetState(ctx));

  const service = () => command.get(FirstSuperAdminService);
  const run = (email: string) => command.get(ClsService).run(() => service().prepare(email));
  const superAdmins = () =>
    ctx.prisma.user.findMany({ where: { role: Role.SUPER_ADMIN }, orderBy: { email: 'asc' } });

  /** What the migrations leave behind in a new database. */
  const seedLocked = () =>
    ctx.prisma.user.create({
      data: {
        email: SEEDED,
        passwordHash: '!locked-pending-reset',
        role: Role.SUPER_ADMIN,
        status: UserStatus.LOCKED,
        profile: { create: { firstName: 'Super', lastName: 'Admin' } },
      },
    });

  const tokenIn = async (email: string, key: 'SetupUrl' | 'PasswordResetUrl') => {
    const sent = await lastEmailTo(ctx, email);
    return new URL(sent!.payload.data[key]).searchParams.get('token')!;
  };
  const choosePassword = (token: string, password = PASSWORD) =>
    request(ctx.http).post('/api/v1/auth/reset-password').send({ token, password });

  it('hands the seeded locked account to the address given, and the link lets them in', async () => {
    const seeded = await seedLocked();
    expect(await run(EMAIL)).toMatchObject({ outcome: 'claimed', email: EMAIL });

    const [account, ...others] = await superAdmins();
    expect(others).toHaveLength(0);
    expect(account).toMatchObject({ id: seeded.id, email: EMAIL, status: UserStatus.LOCKED });
    expect((await login(ctx, EMAIL)).status).toBe(401);

    expect((await choosePassword(await tokenIn(EMAIL, 'SetupUrl'))).status).toBe(200);
    const signedIn = await login(ctx, EMAIL);
    expect(signedIn.status).toBe(200);
    expect((signedIn.body as { data: { user: { role: Role } } }).data.user.role).toBe(
      Role.SUPER_ADMIN,
    );
    // The seeded address no longer leads to the account.
    await request(ctx.http).post('/api/v1/auth/forgot-password').send({ email: SEEDED });
    expect(await lastEmailTo(ctx, SEEDED)).toBeNull();
  });

  it('creates the account when there is none', async () => {
    expect(await run(EMAIL)).toMatchObject({ outcome: 'created' });
    expect((await superAdmins())[0]).toMatchObject({ email: EMAIL, status: UserStatus.LOCKED });
    expect((await choosePassword(await tokenIn(EMAIL, 'SetupUrl'))).status).toBe(200);
    expect((await login(ctx, EMAIL)).status).toBe(200);
  });

  it('can be run again with a corrected address, which retires the first link', async () => {
    await run('ada.obbi@example.com');
    const first = await tokenIn('ada.obbi@example.com', 'SetupUrl');
    await run(EMAIL);
    expect((await superAdmins()).map((u) => u.email)).toEqual([EMAIL]);
    expect((await choosePassword(first)).status).toBe(400);
    expect((await choosePassword(await tokenIn(EMAIL, 'SetupUrl'))).status).toBe(200);
  });

  it('two runs at once leave one super admin', async () => {
    await Promise.all([run(EMAIL), run('second@example.com')]);
    expect(await superAdmins()).toHaveLength(1);
  });

  it('refuses when an active super admin exists, and changes nothing', async () => {
    const { email } = await insertUser(ctx, Role.SUPER_ADMIN);
    const before = await superAdmins();
    await expect(run(EMAIL)).rejects.toThrow(FirstSuperAdminRefusedError);
    await expect(run(email)).rejects.toThrow('active super admin already exists');
    expect(await superAdmins()).toEqual(before);
    expect(await ctx.prisma.emailOutbox.count()).toBe(0);
    expect(await ctx.prisma.passwordResetToken.count()).toBe(0);
  });

  it('unlocks a used account only through its own address', async () => {
    const { email } = await insertUser(ctx, Role.SUPER_ADMIN, { status: UserStatus.LOCKED });
    await expect(run(EMAIL)).rejects.toThrow('under another address');
    expect(await run(email)).toMatchObject({ outcome: 'unlocked' });
    expect((await login(ctx, email)).status).toBe(401);
    const chosen = 'Another-Horse-42!';
    expect((await choosePassword(await tokenIn(email, 'PasswordResetUrl'), chosen)).status).toBe(
      200,
    );
    expect((await login(ctx, email, chosen)).status).toBe(200);
  });

  it('leaves a used account that was switched off alone', async () => {
    const { email } = await insertUser(ctx, Role.SUPER_ADMIN, { status: UserStatus.INACTIVE });
    await expect(run(email)).rejects.toThrow('switched off');
  });

  it("refuses an address that is someone else's account", async () => {
    await seedLocked();
    const { email } = await insertUser(ctx, Role.ADMIN);
    await expect(run(email)).rejects.toThrow('another role');
    expect((await superAdmins())[0].email).toBe(SEEDED);
  });

  it('takes an address and nothing else, and never repeats what was typed', () => {
    expect(readEmailArgument([`--email= ${EMAIL.toUpperCase()} `])).toBe(EMAIL);
    for (const args of [[], ['--email=nobody'], ['--email', EMAIL, `--password=${PASSWORD}`]]) {
      expect(() => readEmailArgument(args)).toThrow(FirstSuperAdminRefusedError);
    }
    try {
      readEmailArgument([`--password=${PASSWORD}`]);
    } catch (err) {
      expect((err as Error).message).not.toContain(PASSWORD);
    }
  });

  it('says what became of the email', async () => {
    const { emailId } = await run(EMAIL);
    const delivery = () => service().delivery(emailId, { attempts: 1 });
    const repo = ctx.app.get(EmailOutboxRepository, { strict: false });

    expect(await delivery()).toMatchObject({
      sent: false,
      message: expect.stringContaining('no worker') as string,
    });
    await repo.claim(emailId, new Date());
    await repo.release(emailId, 'ECONNREFUSED');
    expect((await delivery()).message).toContain('ECONNREFUSED');
    await repo.markFailed(emailId, 'SMTP 535');
    expect((await delivery()).message).toContain('SMTP 535');
    await repo.markSent(emailId, 'provider-id', new Date());
    // The tests run with EMAIL_TRANSPORT=memory: nothing really left.
    expect(await delivery()).toMatchObject({
      sent: false,
      message: expect.stringContaining('memory') as string,
    });
  });
});
