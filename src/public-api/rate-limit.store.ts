import { Injectable, OnModuleDestroy } from '@nestjs/common';

export interface RateLimitHit {
  /** Requests in the current window, including this one. */
  count: number;
  /** When the window ends (ms since epoch). */
  resetAt: number;
}

/**
 * Fixed-window counters. The in-memory store suits one API instance; the
 * Redis store from the platform foundations replaces it when we scale out,
 * by providing RATE_LIMIT_STORE.
 */
export interface RateLimitStore {
  hit(key: string, windowSeconds: number): Promise<RateLimitHit>;
}

export const RATE_LIMIT_STORE = Symbol('RATE_LIMIT_STORE');

@Injectable()
export class InMemoryRateLimitStore implements RateLimitStore, OnModuleDestroy {
  private readonly windows = new Map<string, RateLimitHit>();
  private readonly sweeper: NodeJS.Timeout;

  constructor() {
    // Drop finished windows so memory stays bounded by active callers.
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref();
  }

  hit(key: string, windowSeconds: number, now = Date.now()) {
    const current = this.windows.get(key);
    if (!current || current.resetAt <= now) {
      const fresh = { count: 1, resetAt: now + windowSeconds * 1000 };
      this.windows.set(key, fresh);
      return Promise.resolve({ ...fresh });
    }
    current.count += 1;
    return Promise.resolve({ ...current });
  }

  sweep(now = Date.now()) {
    for (const [key, window] of this.windows) {
      if (window.resetAt <= now) this.windows.delete(key);
    }
  }

  onModuleDestroy() {
    clearInterval(this.sweeper);
  }
}
