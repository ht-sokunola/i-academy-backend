import type Redis from 'ioredis';
import { CacheService } from './cache.service';

describe('CacheService.wrap', () => {
  function fakeRedis(): Redis {
    const store = new Map<string, string>();
    return {
      get: jest.fn((k: string) => Promise.resolve(store.get(k) ?? null)),
      set: jest.fn((k: string, v: string) => {
        store.set(k, v);
        return Promise.resolve('OK');
      }),
    } as unknown as Redis;
  }

  it('computes once for concurrent misses (single-flight) and then serves the cached value', async () => {
    const cache = new CacheService(fakeRedis());
    let calls = 0;
    const compute = () =>
      new Promise<number>((resolve) => {
        calls++;
        setTimeout(() => resolve(42), 20);
      });
    const results = await Promise.all(
      Array.from({ length: 10 }, () => cache.wrap('k', 15, compute)),
    );
    expect(results).toEqual(Array(10).fill(42));
    expect(calls).toBe(1);
    await expect(cache.wrap('k', 15, compute)).resolves.toBe(42);
    expect(calls).toBe(1);
  });

  it('does not cache failures; the next call retries', async () => {
    const cache = new CacheService(fakeRedis());
    await expect(cache.wrap('k', 15, () => Promise.reject(new Error('db down')))).rejects.toThrow();
    await expect(cache.wrap('k', 15, () => Promise.resolve('ok'))).resolves.toBe('ok');
  });
});
