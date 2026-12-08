import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { redisOptions } from './redis.options';

@Injectable()
export class RedisService implements OnModuleDestroy {
  readonly client: Redis;
  private readonly logger = new Logger(RedisService.name);

  constructor(config: ConfigService) {
    this.client = new Redis({
      ...redisOptions(config),
      lazyConnect: true,
      commandTimeout: 3000,
    });
    // Do not log URLs or credentials. Commands fail closed at the caller.
    this.client.on('error', () =>
      this.logger.warn('Redis connection unavailable'),
    );
  }

  onModuleDestroy() {
    this.client.disconnect();
  }
}
