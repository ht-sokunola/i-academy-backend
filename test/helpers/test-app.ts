import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { hash as bcryptHash } from 'bcryptjs';
import Redis from 'ioredis';
import request from 'supertest';
import type { App } from 'supertest/types';
import { v7 as uuidv7 } from 'uuid';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/bootstrap';
import { CLOCK } from '../../src/core/clock/clock';
import { PrismaService } from '../../src/core/prisma/prisma.service';
import { REDIS } from '../../src/core/redis/redis.constants';
import { Role, StudentStatus, UserStatus } from '../../src/generated/prisma/enums';
import { GoogleIdTokenVerifier } from '../../src/modules/auth/google-id-token.verifier';
import { MicrosoftIdTokenVerifier } from '../../src/modules/auth/microsoft-id-token.verifier';
import { EmailOutbox } from '../../src/modules/email/email-outbox.service';
import {
  AttendanceUnavailableError,
  CallAttendance,
  CreatedCall,
  MeetingProvider,
  MeetingProviderError,
  NewCall,
  NewTime,
} from '../../src/modules/meetings/providers/meeting-provider';
import { MeetingProviderFactory } from '../../src/modules/meetings/providers/meeting-provider.factory';
import type { EmailPayload } from '../../src/modules/email/email.types';
import {
  BREACHED_PASSWORD_CHECKER,
  type BreachedPasswordChecker,
} from '../../src/modules/identity/breached-password/breached-password.checker';
import { checkDescribedResponses } from './described-responses';

/** A clock tests can move: `clock.set('2027-01-20T20:00:00+01:00')`. */
export class TestClock {
  private current: Date;
  constructor(iso: string) {
    this.current = new Date(iso);
  }
  now(): Date {
    return new Date(this.current);
  }
  set(iso: string): void {
    this.current = new Date(iso);
  }
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

/** Stands in for Zoom, Google Meet and Teams: records what was asked of each. */
export class FakeMeetingProviders extends MeetingProviderFactory {
  readonly created: { provider: string; call: NewCall }[] = [];
  readonly updated: { id: string; time: NewTime }[] = [];
  readonly cancelled: string[] = [];
  /** What the provider "recorded" for a call, by its provider id. */
  readonly attendance = new Map<string, CallAttendance[]>();
  /** Set to make the provider refuse to move a call. */
  refuseUpdates = false;
  /** Credentials containing this value are refused, like a wrong secret would be. */
  static readonly BAD_SECRET = 'wrong-secret';

  reset(): void {
    this.created.length = 0;
    this.updated.length = 0;
    this.cancelled.length = 0;
    this.attendance.clear();
    this.refuseUpdates = false;
  }

  override build(name: string, credentials: object): MeetingProvider {
    const refuse = () => {
      if (JSON.stringify(credentials).includes(FakeMeetingProviders.BAD_SECRET)) {
        throw new MeetingProviderError(`${name} refused the saved credentials.`, true);
      }
    };
    return {
      verify: () => Promise.resolve(refuse()),
      create: (call: NewCall): Promise<CreatedCall> => {
        refuse();
        this.created.push({ provider: name, call });
        const id = `${name}-${this.created.length}`;
        return Promise.resolve({
          id,
          joinUrl: `https://meet.example/${id}`,
          hostUrl: `https://meet.example/${id}/host`,
        });
      },
      update: (id: string, time: NewTime) => {
        if (this.refuseUpdates) {
          return Promise.reject(
            new MeetingProviderError(`${name} rejected the request (400).`, true),
          );
        }
        this.updated.push({ id, time });
        return Promise.resolve();
      },
      cancel: (id: string) => {
        this.cancelled.push(id);
        return Promise.resolve();
      },
      attendance: (id: string) => {
        const recorded = this.attendance.get(id);
        // Like the real Google Meet client, which cannot read attendance at all.
        if (name === 'google_meet' || !recorded) {
          return Promise.reject(
            new AttendanceUnavailableError(`${name} has no attendance for this meeting.`),
          );
        }
        return Promise.resolve(recorded);
      },
    };
  }
}

export interface TestContext {
  app: NestExpressApplication;
  http: App;
  prisma: PrismaService;
  redis: Redis;
  clock: TestClock;
  outbox: EmailOutbox;
  meetings: FakeMeetingProviders;
}

export const PASSWORD = 'CorrectHorse42!';

/** Stand-in for HIBP: these passwords count as breached. */
export const BREACHED_PASSWORDS = new Set(['Password1234!', 'Qwerty123456!']);
export class FakeBreachedPasswordChecker implements BreachedPasswordChecker {
  readonly checked: string[] = [];
  isBreached(password: string): Promise<boolean | null> {
    this.checked.push(password);
    return Promise.resolve(BREACHED_PASSWORDS.has(password));
  }
}

/** Stand-in for Google: the ID token `google:<email>` is "signed" for that email. */
export class FakeGoogleIdTokenVerifier extends GoogleIdTokenVerifier {
  verify(idToken: string): Promise<string> {
    if (!idToken.startsWith('google:')) return Promise.reject(new Error('bad token'));
    return Promise.resolve(idToken.slice('google:'.length));
  }
}

/** Stand-in for Microsoft: `microsoft:<email>[,<email>]` is "signed" for those addresses. */
export class FakeMicrosoftIdTokenVerifier extends MicrosoftIdTokenVerifier {
  verify(idToken: string): Promise<string[]> {
    if (!idToken.startsWith('microsoft:')) return Promise.reject(new Error('bad token'));
    return Promise.resolve(idToken.slice('microsoft:'.length).split(','));
  }
}

export async function createTestApp(now = '2027-01-20T12:00:00+01:00'): Promise<TestContext> {
  const clock = new TestClock(now);
  const meetings = new FakeMeetingProviders();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CLOCK)
    .useValue(clock)
    .overrideProvider(BREACHED_PASSWORD_CHECKER)
    .useValue(new FakeBreachedPasswordChecker())
    .overrideProvider(GoogleIdTokenVerifier)
    .useValue(new FakeGoogleIdTokenVerifier())
    .overrideProvider(MicrosoftIdTokenVerifier)
    .useValue(new FakeMicrosoftIdTokenVerifier())
    .overrideProvider(MeetingProviderFactory)
    .useValue(meetings)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
  checkDescribedResponses(app);
  configureApp(app);
  try {
    await app.init();
  } catch (err) {
    // A failed boot must not leave DB/Redis connections open (jest would never exit).
    await app.close().catch(() => undefined);
    throw err;
  }
  return {
    app,
    http: app.getHttpServer() as App,
    prisma: app.get(PrismaService),
    redis: app.get<Redis>(REDIS),
    clock,
    outbox: app.get(EmailOutbox),
    meetings,
  };
}

/** Empties every table and Redis between tests. */
export async function resetState(ctx: TestContext): Promise<void> {
  const tables = await ctx.prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await ctx.prisma.$executeRawUnsafe(
    `TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`,
  );
  await ctx.redis.flushdb();
}

export interface TestUser {
  id: string;
  email: string;
  token: string;
  refreshToken: string;
}

export async function insertUser(
  ctx: TestContext,
  role: Role,
  overrides: Partial<{
    email: string;
    status: UserStatus;
    firstName: string;
    /** Store a bcrypt hash, as the old portal API did. */
    bcrypt: boolean;
    /** Students only: leave out the student record (admission not yet accepted). */
    withoutStudentRecord: boolean;
  }> = {},
): Promise<{ id: string; email: string }> {
  const email = overrides.email ?? `${role.toLowerCase()}-${uuidv7().slice(-6)}@example.com`;
  const passwordHash = overrides.bcrypt
    ? await bcryptHash(PASSWORD, 4)
    : await argon2.hash(PASSWORD, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2 });
  const user = await ctx.prisma.user.create({
    data: {
      email,
      passwordHash,
      role,
      status: overrides.status ?? UserStatus.ACTIVE,
      profile: { create: { firstName: overrides.firstName ?? 'Kemi', lastName: 'Adebayo' } },
      ...(role === Role.STUDENT && !overrides.withoutStudentRecord
        ? {
            student: {
              create: {
                studentNumber: `STU-${uuidv7().slice(-8)}`,
                enrollmentDate: new Date(),
                status: StudentStatus.ENROLLED,
              },
            },
          }
        : {}),
    },
  });
  return { id: user.id, email };
}

export async function login(ctx: TestContext, email: string, password = PASSWORD) {
  return request(ctx.http).post('/api/v1/auth/login').send({ email, password });
}

/** Audit entries are written after the answer goes out; a late one would land in a cleared log. */
async function auditEntryOf(ctx: TestContext, userId: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await ctx.prisma.auditLog.count({ where: { userId } })) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('The sign-in was never written to the audit log');
}

/** Creates an active user with this role and signs them in. */
export async function createUser(ctx: TestContext, role: Role, email?: string): Promise<TestUser> {
  const user = await insertUser(ctx, role, { email });
  const res = await login(ctx, user.email);
  if (res.status !== 200) throw new Error(`Login failed: ${JSON.stringify(res.body)}`);
  await auditEntryOf(ctx, user.id);
  const data = (res.body as { data: { token: string; refreshToken: string } }).data;
  return { ...user, token: data.token, refreshToken: data.refreshToken };
}

/** The decrypted template values of the latest queued email to an address. */
export async function lastEmailTo(
  ctx: TestContext,
  email: string,
): Promise<{ templateKey: string; subject: string; payload: EmailPayload } | null> {
  const row = await ctx.prisma.emailOutbox.findFirst({
    where: { toEmail: email },
    // Ids are time-ordered (UUIDv7), and unlike `queuedAt` they don't depend on the test clock.
    orderBy: { id: 'desc' },
  });
  if (!row?.payloadEnc) return null;
  return {
    templateKey: row.templateKey,
    subject: row.subject,
    payload: ctx.outbox.openPayload(row.payloadEnc),
  };
}

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
