import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import type { AssessmentConfig } from '../src/config';
import { Role } from '../src/generated/prisma/enums';
import { AiCaller } from '../src/modules/ai-provider/ai-caller';
import { AssessmentGenerationService } from '../src/modules/assessments/assessment-generation.service';
import { DocumentReader } from '../src/modules/documents/reader/document-reader';
import { WorkerModule } from '../src/worker.module';
import {
  auth,
  createTestApp,
  createUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

const PATH = '/api/v1/ai-provider';
const KEY = 'AIza-very-secret-key-1';

/** Every model call is answered here; nothing leaves the machine. */
type Call = { url: string; method: string; headers: Record<string, string>; redirect?: string };

describe('AI provider settings', () => {
  let ctx: TestContext;
  /** The real worker's module, built separately, as it runs in its own process. */
  let worker: TestingModule;
  let superAdmin: TestUser;
  let admin: TestUser;
  let calls: Call[];
  /** What the providers answer: a status for a URL, 200 unless said. */
  let statusOf: (call: Call) => number;
  const realFetch = global.fetch;

  beforeAll(async () => {
    // The worker first: `@Transactional()` uses the transaction host registered last in a process.
    worker = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    ctx = await createTestApp();
  });
  afterAll(async () => {
    global.fetch = realFetch;
    await worker.close();
    await ctx.app.close();
  });

  beforeEach(async () => {
    await resetState(ctx);
    superAdmin = await createUser(ctx, Role.SUPER_ADMIN);
    admin = await createUser(ctx, Role.ADMIN);
    calls = [];
    statusOf = () => 200;
    global.fetch = ((input: string, init: RequestInit = {}) => {
      const call: Call = {
        url: String(input),
        method: init.method ?? 'GET',
        headers: init.headers as Record<string, string>,
        redirect: init.redirect,
      };
      calls.push(call);
      const status = statusOf(call);
      const questions = Array.from({ length: 2 }, (_, i) => ({
        type: 'multiple_choice',
        question: `Question ${i}?`,
        options: ['A', 'B', 'C', 'D'],
        correct_option_indexes: [0],
        accepted_answers: [],
        explanation: 'Because.',
        difficulty: 'beginner',
        topic: 'Routing',
      }));
      const body =
        status === 200
          ? {
              candidates: [
                {
                  finishReason: 'STOP',
                  content: { parts: [{ text: JSON.stringify({ questions }) }] },
                },
              ],
            }
          : { error: { message: `internal detail about ${KEY}` } };
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    }) as typeof fetch;
    // No real waiting between tries, in either process.
    jest
      .spyOn(AiCaller.prototype as unknown as { pause(): Promise<void> }, 'pause')
      .mockResolvedValue();
  });
  afterEach(() => jest.restoreAllMocks());

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  const save = (body: object, user = superAdmin) => api().put(PATH).set(as(user)).send(body);
  const read = () => api().get(PATH).set(as(superAdmin)).expect(200);
  const google = { provider: 'google', api_key: KEY, model: 'gemini-main' };
  const azure = {
    provider: 'azure-openai',
    api_key: 'azure-secret',
    endpoint: 'https://academy.openai.azure.com/',
    deployment: 'questions',
  };
  const generations = () => calls.filter((call) => call.url.includes(':generateContent'));

  /** Changes the worker's and the API's environment settings for one test. */
  const withEnvironment = async (
    ai: Partial<AssessmentConfig['ai']>,
    test: () => Promise<void>,
  ) => {
    const targets = [ctx.app, worker].map(
      (app) =>
        app.get(ConfigService, { strict: false }).getOrThrow<AssessmentConfig>('assessment').ai,
    );
    const before = targets.map((target) => ({ ...target }));
    targets.forEach((target) => Object.assign(target, ai));
    try {
      await test();
    } finally {
      targets.forEach((target, i) => Object.assign(target, before[i]));
    }
  };

  /** Asks for an assessment through the API and writes it in the worker. */
  const generate = async () => {
    const res = await api()
      .post('/api/v1/assessments/generate')
      .set(as(superAdmin))
      .send({
        course_type: 'cybersecurity',
        difficulty: 'beginner',
        question_type: 'multiple_choice',
        num_questions: 2,
        variant: 'track',
      })
      .expect(202);
    const taskId = res.body.data.task_id as string;
    // Not the last attempt: a busy provider must still not be left to the queue to retry.
    const outcome = await worker
      .get(AssessmentGenerationService, { strict: false })
      .run(taskId, false);
    const assessment = await ctx.prisma.assessment.findFirstOrThrow({
      orderBy: { id: 'desc' },
      include: { questions: true },
    });
    return { outcome, assessment };
  };

  it('is for the super admin only', async () => {
    const others = [
      admin,
      await createUser(ctx, Role.TRAINER),
      await createUser(ctx, Role.TUTOR),
      await createUser(ctx, Role.STUDENT),
    ];
    for (const user of others) {
      await api().get(PATH).set(as(user)).expect(403);
      await save(google, user).expect(403);
      await api().delete(PATH).set(as(user)).expect(403);
      await api().post(`${PATH}/test`).set(as(user)).expect(403);
    }
    await api().get(PATH).expect(401);
    expect(calls).toEqual([]);
    expect(await ctx.prisma.aiProviderSetting.count()).toBe(0);
  });

  it('uses the environment settings until something is saved, and again once cleared', async () => {
    const before = await read();
    expect(before.body.data).toMatchObject({
      source: 'environment',
      provider: 'fake',
      environment: { provider: 'fake', configured: true },
    });
    expect((await generate()).assessment.questions[0].question).toContain('Sample question');
    expect(calls).toEqual([]);

    await save(google).expect(200);
    await api().delete(PATH).set(as(superAdmin)).expect(200);
    const after = await read();
    expect(after.body.data).toMatchObject({ source: 'environment', provider: 'fake' });
    expect(after.body.data.providers.google).toMatchObject({ configured: false, key: null });
    expect(await ctx.prisma.aiProviderSetting.count()).toBe(0);
    calls = [];
    expect((await generate()).outcome).toBe('done');
    expect(calls).toEqual([]);

    await withEnvironment(
      { provider: 'google', apiKey: 'env-key', model: 'env-model' },
      async () => {
        await generate();
        expect(generations()[0].url).toContain('/models/env-model:');
        expect(generations()[0].headers['x-goog-api-key']).toBe('env-key');
      },
    );
  });

  it('reaches a worker that is already running, on its next job', async () => {
    await save(google).expect(200);
    const first = await generate();
    expect(first.outcome).toBe('done');
    expect(first.assessment.questions).toHaveLength(2);
    expect(generations().map((call) => call.url)).toEqual([
      expect.stringContaining('/models/gemini-main:generateContent'),
    ]);
    expect(generations()[0].headers['x-goog-api-key']).toBe(KEY);

    await save({ provider: 'google', model: 'gemini-other' }).expect(200);
    await generate();
    expect(generations().at(-1)?.url).toContain('/models/gemini-other:');
    // The key was left out of the second save, so the saved one was kept.
    expect(generations().at(-1)?.headers['x-goog-api-key']).toBe(KEY);
  });

  it('never gives a key back, and keeps it sealed', async () => {
    const saved = await save(google).expect(200);
    const seen = [
      saved,
      await read(),
      await api().post(`${PATH}/test`).set(as(superAdmin)).expect(200),
      await api().get('/api/v1/system/health/detail').set(as(superAdmin)).expect(200),
      await save({ ...google, model: 'no spaces allowed' }).expect(400),
    ];
    statusOf = () => 401;
    seen.push(await save({ ...google, api_key: 'another-secret' }).expect(400));
    for (const res of seen) expect(res.text).not.toMatch(/very-secret|another-secret/);
    expect(saved.body.data.providers.google).toMatchObject({ configured: true, key: 'saved' });
    const row = await ctx.prisma.aiProviderSetting.findUniqueOrThrow({ where: { id: 1 } });
    expect(row.google).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toContain(KEY);
    expect(row.updatedById).toBe(superAdmin.id);
  });

  it('records who changed it in the audit log, without the key', async () => {
    await save(google).expect(200);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const log = await ctx.prisma.auditLog.findFirstOrThrow({ where: { path: PATH } });
    expect(log).toMatchObject({ method: 'PUT', statusCode: 200, userId: superAdmin.id });
    expect(JSON.stringify(log)).not.toContain(KEY);
  });

  it('saves nothing the provider refuses, and says which field is wrong', async () => {
    const missing = await save({ provider: 'openai' }).expect(400);
    expect(missing.body.field).toBe('api_key');
    statusOf = () => 401;
    expect((await save(google).expect(400)).body.field).toBe('api_key');
    statusOf = () => 404;
    expect((await save(google).expect(400)).body.field).toBe('model');
    statusOf = ({ url }) => (url.includes('spare') ? 404 : 200);
    const fallback = await save({ ...google, fallback_model: 'spare' }).expect(400);
    expect(fallback.body.field).toBe('fallback_model');
    const same = await save({ ...google, fallback_model: 'gemini-main' }).expect(400);
    expect(same.body.field).toBe('fallback_model');
    for (const provider of ['fake', 'skynet']) await save({ ...google, provider }).expect(400);
    expect(await ctx.prisma.aiProviderSetting.count()).toBe(0);
  });

  it('saves while the provider is too busy to check, and says so', async () => {
    statusOf = () => 503;
    const res = await save(google).expect(200);
    expect(res.body.data).toMatchObject({ source: 'saved', verified: false });
    const test = await api().post(`${PATH}/test`).set(as(superAdmin)).expect(422);
    expect(test.body.message).toContain('Google is busy');
    statusOf = () => 200;
    const ok = await api().post(`${PATH}/test`).set(as(superAdmin)).expect(200);
    expect(ok.body.data).toEqual({ provider: 'google', model: 'gemini-main', ok: true });
  });

  it('calls only Azure’s own hosts, and keeps an Azure key with its endpoint', async () => {
    for (const endpoint of [
      'http://academy.openai.azure.com',
      'https://169.254.169.254',
      'https://localhost:5433',
      'https://academy.openai.azure.com.evil.com',
      undefined,
    ]) {
      const res = await save({ ...azure, endpoint }).expect(400);
      expect(res.body.field).toBe('endpoint');
    }
    expect(calls).toEqual([]);

    const saved = await save(azure).expect(200);
    expect(saved.body.data.providers['azure-openai']).toMatchObject({
      endpoint: 'https://academy.openai.azure.com',
      deployment: 'questions',
      key: 'saved',
    });
    expect(calls[0]).toMatchObject({ redirect: 'error' });
    // Another endpoint does not get the key that was typed for the first.
    calls = [];
    const moved = await save({
      ...azure,
      api_key: undefined,
      endpoint: 'https://other.openai.azure.com',
    }).expect(400);
    expect(moved.body.field).toBe('api_key');
    expect(calls).toEqual([]);
  });

  it('can change the model while the key stays in the environment', async () => {
    await withEnvironment({ provider: 'google', apiKey: 'env-key' }, async () => {
      const res = await save({ provider: 'google', model: 'gemini-main' }).expect(200);
      expect(res.body.data.providers.google.key).toBe('environment');
      await generate();
      expect(generations()[0].headers['x-goog-api-key']).toBe('env-key');
      expect(res.text).not.toContain('env-key');
    });
    // The environment's key is gone: the job says what to do, and nothing is called.
    calls = [];
    const { outcome, assessment } = await generate();
    expect(outcome).toBe('failed');
    expect(assessment.failureReason).toContain('no API key for Google');
    expect(calls).toEqual([]);
    expect((await read()).body.data.problem).toContain('no API key for Google');
  });

  it('falls back to the second model when the first stays overloaded', async () => {
    await save({ ...google, fallback_model: 'gemini-spare' }).expect(200);
    statusOf = ({ url }) => (url.includes('gemini-main') ? 503 : 200);
    const { outcome, assessment } = await generate();
    expect(outcome).toBe('done');
    expect(assessment.status).toBe('READY');
    expect(generations().map(({ url }) => (url.includes('spare') ? 'spare' : 'main'))).toEqual([
      'main',
      'main',
      'main',
      'main',
      'spare',
    ]);
  });

  it('fails once, for good, with a reason people can act on', async () => {
    await save(google).expect(200);
    statusOf = () => 503;
    const { outcome, assessment } = await generate();
    // Resolved rather than thrown, so the queue does not run it all again.
    expect(outcome).toBe('failed');
    expect(generations()).toHaveLength(4);
    expect(assessment.status).toBe('FAILED');
    expect(assessment.failureReason).toMatch(/busy right now\. Please try again/);
    expect(assessment.failureReason).not.toMatch(/503|gemini|internal detail|secret/i);
  });

  it('reads documents with the same choice and the same patience', async () => {
    await save(google).expect(200);
    statusOf = () => 429;
    const reader = worker.get(DocumentReader, { strict: false });
    await expect(
      reader.read({
        bytes: Buffer.from('%PDF-1.7'),
        contentType: 'application/pdf',
        fileName: 'x.pdf',
        expectedType: null,
      }),
    ).rejects.toMatchObject({ retryable: false, message: expect.stringContaining('busy') });
    expect(generations()).toHaveLength(4);
  });

  it('shows the provider really in force on the System page', async () => {
    const ai = async () =>
      (await api().get('/api/v1/system/health/detail').set(as(superAdmin)).expect(200)).body.data
        .ai as unknown;
    expect(await ai()).toEqual({ provider: 'fake', configured: true });
    await save(google).expect(200);
    expect(await ai()).toEqual({ provider: 'google', configured: true });
  });
});
