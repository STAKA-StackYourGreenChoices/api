import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { clientIp } from '../common/client-ip';
import {
  PUBLIC_DEFAULTS,
  PUBLIC_ENDPOINT_KEY,
  type PublicEndpointOptions,
} from './public-endpoint.decorator';
import { RATE_LIMIT_STORE, type RateLimitStore } from './rate-limit.store';

/** Per-IP, per-route fixed-window limit for public endpoints. */
@Injectable()
export class IpRateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(RATE_LIMIT_STORE) private readonly store: RateLimitStore,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options = {
      ...PUBLIC_DEFAULTS,
      ...this.reflector.getAllAndOverride<PublicEndpointOptions | undefined>(
        PUBLIC_ENDPOINT_KEY,
        [context.getHandler(), context.getClass()],
      ),
    };
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const route = `${context.getClass().name}.${context.getHandler().name}`;
    const { count, resetAt } = await this.store.hit(
      `public:${route}:${clientIp(req)}`,
      options.windowSeconds,
    );
    const retryAfter = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));

    res.setHeader('X-RateLimit-Limit', String(options.limit));
    res.setHeader(
      'X-RateLimit-Remaining',
      String(Math.max(0, options.limit - count)),
    );
    if (count > options.limit) {
      res.setHeader('Retry-After', String(retryAfter));
      res.setHeader('Cache-Control', 'no-store');
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: `Too many requests. Try again in ${retryAfter} seconds.`,
          retryAfter,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
