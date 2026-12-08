import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';
import {
  PUBLIC_DEFAULTS,
  PUBLIC_ENDPOINT_KEY,
  type PublicEndpointOptions,
} from './public-endpoint.decorator';

/**
 * Successful GETs may be cached by browsers and CDNs for `maxAge` seconds;
 * errors (e.g. a link that was just stopped) are never cached.
 */
@Injectable()
export class PublicCacheInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const { maxAge } = {
      ...PUBLIC_DEFAULTS,
      ...this.reflector.getAllAndOverride<PublicEndpointOptions | undefined>(
        PUBLIC_ENDPOINT_KEY,
        [context.getHandler(), context.getClass()],
      ),
    };
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const cacheable = req.method === 'GET' && maxAge > 0;

    res.setHeader('Cache-Control', 'no-store');
    return next.handle().pipe(
      tap(() => {
        if (cacheable) {
          res.setHeader('Cache-Control', `public, max-age=${maxAge}`);
        }
      }),
    );
  }
}
