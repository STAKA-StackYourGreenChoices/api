import {
  applyDecorators,
  SetMetadata,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiTooManyRequestsResponse } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { IpRateLimitGuard } from './ip-rate-limit.guard';
import { PublicCacheInterceptor } from './public-cache.interceptor';

export interface PublicEndpointOptions {
  /** Requests allowed per IP per window. Default 60. */
  limit?: number;
  /** Window length in seconds. Default 60. */
  windowSeconds?: number;
  /** Seconds shared caches may keep a 200 response; 0 = no-store. Default 60. */
  maxAge?: number;
}

export const PUBLIC_ENDPOINT_KEY = 'publicEndpoint';

export const PUBLIC_DEFAULTS: Required<PublicEndpointOptions> = {
  limit: 60,
  windowSeconds: 60,
  maxAge: 60,
};

/**
 * Everything a /public/* route needs: no sign-in, CORS for any origin (set
 * in configureApp), `Cache-Control: public, max-age=60` on success, and a
 * per-IP rate limit that answers 429 with Retry-After.
 */
export function PublicEndpoint(options: PublicEndpointOptions = {}) {
  const settings = { ...PUBLIC_DEFAULTS, ...options };
  return applyDecorators(
    Public(),
    SetMetadata(PUBLIC_ENDPOINT_KEY, settings),
    UseGuards(IpRateLimitGuard),
    UseInterceptors(PublicCacheInterceptor),
    ApiTooManyRequestsResponse({
      description: `More than ${settings.limit} requests in ${settings.windowSeconds}s from this IP; see Retry-After`,
    }),
  );
}
