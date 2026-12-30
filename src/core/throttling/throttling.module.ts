import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import Redis from 'ioredis';
import { REDIS } from '../redis/redis.constants';

/** Redis-backed so limits hold across api replicas. Routes tighten with `@Throttle`. */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [REDIS],
      useFactory: (redis: Redis) => ({
        throttlers: [{ name: 'default', ttl: 60_000, limit: 600 }],
        storage: new ThrottlerStorageRedisService(redis),
      }),
    }),
  ],
})
export class ThrottlingModule {}
