import { Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { AppConfigModule } from '../config';
import { AppCacheModule } from './cache/cache.module';
import { ClockModule } from './clock/clock.module';
import { ContextModule } from './context/context.module';
import { AppLoggerModule } from './logger/logger.module';
import { PrismaModule } from './prisma/prisma.module';
import { QueueModule } from './queue/queue.module';
import { RedisModule } from './redis/redis.module';
import { StorageModule } from './storage/storage.module';

/**
 * Infrastructure shared by the api and worker processes. No business logic lives here.
 */
@Module({
  imports: [
    AppConfigModule,
    AppLoggerModule,
    PrismaModule,
    RedisModule,
    ContextModule,
    QueueModule,
    ClockModule,
    AppCacheModule,
    StorageModule,
    EventEmitterModule.forRoot({ wildcard: false, ignoreErrors: false }),
  ],
  exports: [QueueModule],
})
export class CoreModule {}
