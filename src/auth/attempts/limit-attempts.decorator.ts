import { applyDecorators, SetMetadata, UseInterceptors } from '@nestjs/common';
import { ApiTooManyRequestsResponse } from '@nestjs/swagger';
import { AttemptLimitInterceptor } from './attempt-limit.interceptor';

export interface AttemptRule {
  scope: string;
  limit: number;
  failuresOnly: boolean;
  identity: 'email' | 'user';
}
export const ATTEMPT_RULE = 'authAttemptRule';
export function LimitAttempts(rule: AttemptRule) {
  return applyDecorators(
    SetMetadata(ATTEMPT_RULE, rule),
    UseInterceptors(AttemptLimitInterceptor),
    ApiTooManyRequestsResponse({
      description: 'Attempt limit reached',
      headers: {
        'Retry-After': {
          description: 'Seconds until another attempt is allowed',
          schema: { type: 'integer' },
        },
      },
    }),
  );
}
