import { Inject, Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS } from '../redis/redis.constants';

/**
 * Small JSON cache over Redis. Shared by all replicas; never used for PII
 * lists. Cache failures degrade to computing the value, they never fail the request.
 *
 * Single-flight: concurrent misses for the same key in this process share one computation, so
 * a cache expiry under load (e.g. 10 admins polling the dashboard) runs the aggregates once
 * instead of once per request.
 */
@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async wrap<T>(key: string, ttlSeconds: number, compute: () => Promise<T>): Promise<T> {
    try {
      const hit = await this.redis.get(`cache:${key}`);
      if (hit !== null) return JSON.parse(hit) as T;
    } catch (err) {
      this.logger.warn({ err, key }, 'Cache read failed');
    }
    const pending = this.inFlight.get(key) as Promise<T> | undefined;
    if (pending) return pending;
    const run = this.computeAndStore(key, ttlSeconds, compute).finally(() =>
      this.inFlight.delete(key),
    );
    this.inFlight.set(key, run);
    return run;
  }

  private async computeAndStore<T>(
    key: string,
    ttlSeconds: number,
    compute: () => Promise<T>,
  ): Promise<T> {
    const value = await compute();
    try {
      await this.redis.set(`cache:${key}`, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (err) {
      this.logger.warn({ err, key }, 'Cache write failed');
    }
    return value;
  }

  async invalidatePrefix(prefix: string): Promise<void> {
    const stream = this.redis.scanStream({ match: `cache:${prefix}*`, count: 200 });
    for await (const keys of stream as AsyncIterable<string[]>) {
      if (keys.length) await this.redis.unlink(...keys);
    }
  }
}
