import request from 'supertest';
import { Role } from '../src/generated/prisma/enums';
import { auth, createTestApp, createUser, resetState, TestContext } from './helpers/test-app';

describe('Platform', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => resetState(ctx));

  it('reports liveness and readiness without the response envelope', async () => {
    const live = await request(ctx.http).get('/health/live').expect(200);
    expect(live.body).toEqual({ status: 'ok' });
    const ready = await request(ctx.http).get('/health/ready').expect(200);
    expect(ready.body.info).toMatchObject({
      database: { status: 'up' },
      redis: { status: 'up' },
    });
  });

  it('answers a missing route with the error envelope and a request id', async () => {
    const res = await request(ctx.http).get('/api/v1/nope').expect(404);
    expect(res.body).toEqual({
      success: false,
      statusCode: 404,
      code: 'NOT_FOUND',
      message: "This endpoint doesn't exist.",
      requestId: expect.any(String),
    });
    expect(res.headers['x-request-id']).toBe(res.body.requestId);
  });

  it('reuses a well-formed X-Request-Id', async () => {
    const res = await request(ctx.http)
      .get('/health/live')
      .set('X-Request-Id', 'lb-12345678')
      .expect(200);
    expect(res.headers['x-request-id']).toBe('lb-12345678');
  });

  it('sends security headers and never lets responses be cached', async () => {
    const user = await createUser(ctx, Role.ADMIN);
    const res = await request(ctx.http).get('/api/v1/auth/me').set(auth(user.token)).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('allows only the listed browser origins', async () => {
    const ok = await request(ctx.http)
      .options('/api/v1/auth/login')
      .set('Origin', 'https://portal.test')
      .set('Access-Control-Request-Method', 'POST');
    expect(ok.headers['access-control-allow-origin']).toBe('https://portal.test');
    const other = await request(ctx.http)
      .options('/api/v1/auth/login')
      .set('Origin', 'https://evil.test')
      .set('Access-Control-Request-Method', 'POST');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rejects unknown properties and malformed JSON', async () => {
    const extra = await request(ctx.http)
      .post('/api/v1/auth/login')
      .send({ email: 'a@example.com', password: 'x', isAdmin: true });
    expect(extra.status).toBe(400);
    const broken = await request(ctx.http)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email":');
    expect(broken.status).toBe(400);
    expect(broken.body.message).toBe('The request body is not valid JSON.');
  });

  it('throttles repeated sign-in attempts from one client', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const res = await request(ctx.http)
        .post('/api/v1/auth/login')
        .send({ email: `user${i}@example.com`, password: 'x' });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[11]).toBe(429);
  });

  it('records writes, and only writes, in the audit log', async () => {
    const user = await createUser(ctx, Role.ADMIN);
    await request(ctx.http).get('/api/v1/auth/me').set(auth(user.token)).expect(200);
    await request(ctx.http).post('/api/v1/auth/logout').set(auth(user.token)).send({}).expect(200);
    // The row is written after the response has gone out.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const rows = await ctx.prisma.auditLog.findMany({ orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => `${r.method} ${r.path} ${r.statusCode}`)).toEqual([
      'POST /api/v1/auth/login 200',
      'POST /api/v1/auth/logout 200',
    ]);
    expect(rows[1]).toMatchObject({ userId: user.id, userEmail: user.email, userRole: 'ADMIN' });
  });
});
