import { Global, Module } from '@nestjs/common';
import { IpRateLimitGuard } from './ip-rate-limit.guard';
import { PublicCacheInterceptor } from './public-cache.interceptor';
import { InMemoryRateLimitStore, RATE_LIMIT_STORE } from './rate-limit.store';

/** Shared pieces behind @PublicEndpoint(). */
@Global()
@Module({
  providers: [
    { provide: RATE_LIMIT_STORE, useClass: InMemoryRateLimitStore },
    IpRateLimitGuard,
    PublicCacheInterceptor,
  ],
  exports: [RATE_LIMIT_STORE, IpRateLimitGuard, PublicCacheInterceptor],
})
export class PublicApiModule {}
