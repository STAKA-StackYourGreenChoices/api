import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';
import { IpRateLimitGuard } from './ip-rate-limit.guard';
import { PublicCacheInterceptor } from './public-cache.interceptor';
import { InMemoryRateLimitStore } from './rate-limit.store';

class TagsController {
  find() {}
}

const context = (
  options: Record<string, unknown> | undefined,
  req: Record<string, unknown> = {},
) => {
  const headers: Record<string, string> = {};
  const reflector = {
    getAllAndOverride: () => options,
  } as unknown as Reflector;
  const ctx = {
    getClass: () => TagsController,
    getHandler: () => TagsController.prototype.find,
    switchToHttp: () => ({
      getRequest: () => ({ ip: '203.0.113.9', method: 'GET', ...req }),
      getResponse: () => ({
        setHeader: (name: string, value: string) => (headers[name] = value),
      }),
    }),
  } as unknown as ExecutionContext;
  return { ctx, headers, reflector };
};

describe('InMemoryRateLimitStore', () => {
  it('counts within a window and starts over after it', async () => {
    const store = new InMemoryRateLimitStore();
    const t0 = 1_000_000;
    expect((await store.hit('k', 60, t0)).count).toBe(1);
    expect((await store.hit('k', 60, t0 + 1000)).count).toBe(2);
    expect((await store.hit('k', 60, t0 + 61_000)).count).toBe(1);
    store.onModuleDestroy();
  });

  it('sweeps finished windows', async () => {
    const store = new InMemoryRateLimitStore();
    await store.hit('old', 1, 0);
    store.sweep(5_000);
    expect((await store.hit('old', 1, 5_000)).count).toBe(1);
    store.onModuleDestroy();
  });
});

describe('IpRateLimitGuard', () => {
  it('allows up to the limit, then answers 429 with Retry-After', async () => {
    const store = new InMemoryRateLimitStore();
    const { ctx, headers, reflector } = context({
      limit: 2,
      windowSeconds: 30,
    });
    const guard = new IpRateLimitGuard(reflector, store);

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(headers['X-RateLimit-Remaining']).toBe('0');

    const error = await guard.canActivate(ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(429);
    expect(Number(headers['Retry-After'])).toBeGreaterThan(0);
    expect(Number(headers['Retry-After'])).toBeLessThanOrEqual(30);
    store.onModuleDestroy();
  });

  it('counts each IP separately', async () => {
    const store = new InMemoryRateLimitStore();
    const a = context({ limit: 1 }, { ip: '198.51.100.1' });
    const b = context({ limit: 1 }, { ip: '198.51.100.2' });
    await new IpRateLimitGuard(a.reflector, store).canActivate(a.ctx);
    await expect(
      new IpRateLimitGuard(b.reflector, store).canActivate(b.ctx),
    ).resolves.toBe(true);
    store.onModuleDestroy();
  });
});

describe('PublicCacheInterceptor', () => {
  it('marks a successful GET publicly cacheable for 60 seconds', async () => {
    const { ctx, headers, reflector } = context(undefined);
    await lastValueFrom(
      new PublicCacheInterceptor(reflector).intercept(ctx, {
        handle: () => of({ ok: true }),
      }),
    );
    expect(headers['Cache-Control']).toBe('public, max-age=60');
  });

  it('never caches errors or POSTs', async () => {
    const failing = context(undefined);
    await expect(
      lastValueFrom(
        new PublicCacheInterceptor(failing.reflector).intercept(failing.ctx, {
          handle: () => throwError(() => new Error('gone')),
        }),
      ),
    ).rejects.toThrow('gone');
    expect(failing.headers['Cache-Control']).toBe('no-store');

    const post = context(undefined, { method: 'POST' });
    await lastValueFrom(
      new PublicCacheInterceptor(post.reflector).intercept(post.ctx, {
        handle: () => of(null),
      }),
    );
    expect(post.headers['Cache-Control']).toBe('no-store');
  });
});
