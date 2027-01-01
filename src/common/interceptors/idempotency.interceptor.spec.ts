import type { CallHandler, ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type Redis from 'ioredis';
import { lastValueFrom, of } from 'rxjs';
import { IdempotencyInterceptor } from './idempotency.interceptor';

/** Just enough of Redis: SET with NX, GET and DEL over a map. */
function fakeRedis(): Redis {
  const rows = new Map<string, string>();
  return {
    set: (key: string, value: string, ...options: unknown[]) => {
      if (options.includes('NX') && rows.has(key)) return Promise.resolve(null);
      rows.set(key, value);
      return Promise.resolve('OK');
    },
    get: (key: string) => Promise.resolve(rows.get(key) ?? null),
    del: (key: string) => Promise.resolve(Number(rows.delete(key))),
  } as unknown as Redis;
}

describe('IdempotencyInterceptor', () => {
  const reflector = { get: () => true } as unknown as Reflector;
  let interceptor: IdempotencyInterceptor;
  let calls: number;
  beforeEach(() => {
    interceptor = new IdempotencyInterceptor(reflector, fakeRedis());
    calls = 0;
  });

  const send = (request: { user?: string; ip?: string; url?: string }) => {
    const context = {
      getHandler: () => undefined,
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          originalUrl: request.url ?? '/api/v1/things',
          ip: request.ip ?? '10.0.0.1',
          user: request.user ? { id: request.user } : undefined,
          headers: { 'idempotency-key': 'same-key-123' },
        }),
      }),
    } as unknown as ExecutionContext;
    const next: CallHandler = { handle: () => of(`answer ${(calls += 1)}`) };
    return lastValueFrom(interceptor.intercept(context, next));
  };

  it('replays the first answer to the same caller', async () => {
    expect(await send({ user: 'ada' })).toBe('answer 1');
    expect(await send({ user: 'ada' })).toBe('answer 1');
    expect(calls).toBe(1);
  });

  it('never replays one caller’s answer to another, or to a request for another record', async () => {
    expect(await send({ user: 'ada' })).toBe('answer 1');
    expect(await send({ user: 'eve' })).toBe('answer 2');
    expect(await send({})).toBe('answer 3');
    expect(await send({ ip: '10.0.0.2' })).toBe('answer 4');
    expect(await send({ user: 'ada', url: '/api/v1/things/2' })).toBe('answer 5');
  });
});
