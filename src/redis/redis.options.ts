import { ConfigService } from '@nestjs/config';
import { RedisOptions } from 'ioredis';

export function redisOptions(config: ConfigService): RedisOptions {
  const url = new URL(
    config.get<string>('REDIS_URL') ?? 'redis://127.0.0.1:6379/0',
  );
  if (!['redis:', 'rediss:'].includes(url.protocol)) {
    throw new Error('REDIS_URL must use redis:// or rediss://');
  }
  const db = Number(url.pathname.slice(1) || 0);
  if (!Number.isSafeInteger(db) || db < 0)
    throw new Error('Invalid Redis database');
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port || 6379),
    username: decodeURIComponent(url.username) || undefined,
    password: decodeURIComponent(url.password) || undefined,
    db,
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
    connectTimeout: 2000,
    maxRetriesPerRequest: 1,
  };
}

export function redisNamespace(config: ConfigService): string {
  const value = config.get<string>('REDIS_NAMESPACE') ?? 'staka';
  if (!/^[a-zA-Z0-9_-]+$/.test(value))
    throw new Error('Invalid REDIS_NAMESPACE');
  return value;
}
