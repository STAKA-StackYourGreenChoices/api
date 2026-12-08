import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { from, lastValueFrom } from 'rxjs';
import { clientIp } from '../../common/client-ip';
import { RateLimitService } from '../../rate-limit/rate-limit.service';
import { ATTEMPT_RULE, AttemptRule } from './limit-attempts.decorator';

@Injectable()
export class AttemptLimitInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly limits: RateLimitService,
  ) {}
  intercept(context: ExecutionContext, next: CallHandler) {
    return from(this.run(context, next));
  }
  private async run(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<unknown> {
    const rule = this.reflector.get<AttemptRule>(
      ATTEMPT_RULE,
      context.getHandler(),
    );
    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: { id: string } }>();
    const body = request.body as Record<string, unknown> | undefined;
    const identity =
      rule.identity === 'user'
        ? request.user?.id
        : typeof body?.email === 'string'
          ? JSON.stringify([clientIp(request), body.email.trim().toLowerCase()])
          : undefined;
    if (!identity) return lastValueFrom(next.handle());
    const [ticket] = await this.limits.take([
      { ...rule, identity, windowMs: 15 * 60 * 1000 },
    ]);
    let result: unknown;
    try {
      result = await lastValueFrom(next.handle());
    } catch (error) {
      if (
        rule.failuresOnly &&
        !(error instanceof HttpException && error.getStatus() === 401)
      )
        await this.limits.refund(ticket);
      throw error;
    }
    if (rule.failuresOnly) await this.limits.refund(ticket, true);
    return result;
  }
}
