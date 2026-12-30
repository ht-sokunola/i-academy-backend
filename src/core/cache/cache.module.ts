import { Global, Module } from '@nestjs/common';
import { CacheService } from './cache.service';
import { RateLimiterService } from './rate-limiter.service';

@Global()
@Module({
  providers: [CacheService, RateLimiterService],
  exports: [CacheService, RateLimiterService],
})
export class AppCacheModule {}
