import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS } from '../redis/redis.constants';

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

/**
 * Fixed-window counters for limits keyed by something other than the client IP
 * (per email, per user) — complements the IP-based throttler.
 */
@Injectable()
export class RateLimiterService {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async hit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const redisKey = `rl:${key}`;
    const results = await this.redis.multi().incr(redisKey).ttl(redisKey).exec();
    const count = Number(results?.[0]?.[1] ?? 0);
    let ttl = Number(results?.[1]?.[1] ?? -1);
    if (ttl < 0) {
      await this.redis.expire(redisKey, windowSeconds);
      ttl = windowSeconds;
    }
    return { allowed: count <= limit, count, retryAfterSeconds: ttl };
  }

  /** True the first time per window — used to send an alert at most once. */
  async once(key: string, windowSeconds: number): Promise<boolean> {
    return (await this.redis.set(`once:${key}`, '1', 'EX', windowSeconds, 'NX')) === 'OK';
  }
}
