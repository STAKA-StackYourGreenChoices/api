import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID } from 'node:crypto';
import { RedisService } from '../redis/redis.service';
import { redisNamespace } from '../redis/redis.options';
import { TooManyAttemptsException } from './too-many-attempts.exception';

export interface LimitRule {
  scope: string;
  identity: string;
  limit: number;
  windowMs: number;
}
export interface LimitTicket {
  key: string;
  token: string;
}

// All buckets are checked and reserved atomically, including concurrent requests.
const TAKE = `
local retry = 0
for i,key in ipairs(KEYS) do
  local count = tonumber(redis.call('HGET', key, 'count') or '0')
  if count >= tonumber(ARGV[(i-1)*3+1]) then
    retry = math.max(retry, redis.call('PTTL', key))
  end
end
if retry > 0 then return {retry} end
local result = {0}
for i,key in ipairs(KEYS) do
  if redis.call('EXISTS', key) == 0 then
    redis.call('HSET', key, 'count', 0, 'token', ARGV[(i-1)*3+3])
    redis.call('PEXPIRE', key, ARGV[(i-1)*3+2])
  end
  redis.call('HINCRBY', key, 'count', 1)
  table.insert(result, redis.call('HGET', key, 'token'))
end
return result`;

@Injectable()
export class RateLimitService {
  private readonly prefix: string;
  private readonly secret: string;
  constructor(
    private readonly redis: RedisService,
    config: ConfigService,
  ) {
    this.prefix = `{${redisNamespace(config)}-limits}`;
    this.secret = config.getOrThrow<string>('JWT_SECRET');
  }

  async take(rules: LimitRule[]): Promise<LimitTicket[]> {
    if (!rules.length) return [];
    for (const rule of rules) {
      if (
        !Number.isSafeInteger(rule.limit) ||
        rule.limit < 1 ||
        !Number.isSafeInteger(rule.windowMs) ||
        rule.windowMs < 1
      )
        throw new Error('Invalid rate limit');
    }
    const keys = rules.map(
      (r) =>
        `${this.prefix}:${createHmac('sha256', this.secret)
          .update(JSON.stringify([r.scope, r.identity]))
          .digest('hex')}`,
    );
    let result: (number | string)[];
    try {
      result = (await this.redis.client.eval(
        TAKE,
        keys.length,
        ...keys,
        ...rules.flatMap((r) => [r.limit, r.windowMs, randomUUID()]),
      )) as (number | string)[];
    } catch {
      throw new ServiceUnavailableException(
        'Rate limiting is temporarily unavailable',
      );
    }
    if (Number(result[0]) > 0)
      throw new TooManyAttemptsException(
        Math.max(1, Math.ceil(Number(result[0]) / 1000)),
      );
    return keys.map((key, i) => ({ key, token: String(result[i + 1]) }));
  }

  async refund(ticket: LimitTicket, clear = false): Promise<void> {
    try {
      await this.redis.client.eval(
        `
if redis.call('HGET', KEYS[1], 'token') == ARGV[1] then
  if ARGV[2] == '1' then redis.call('DEL', KEYS[1])
  elseif tonumber(redis.call('HGET', KEYS[1], 'count') or '0') > 0 then redis.call('HINCRBY', KEYS[1], 'count', -1) end
end
return 1`,
        1,
        ticket.key,
        ticket.token,
        clear ? '1' : '0',
      );
    } catch {
      throw new ServiceUnavailableException(
        'Rate limiting is temporarily unavailable',
      );
    }
  }
}
