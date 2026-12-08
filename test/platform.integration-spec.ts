import { Test } from '@nestjs/testing';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  BullModule,
  getQueueToken,
  Processor,
  WorkerHost,
} from '@nestjs/bullmq';
import { Job, Queue, QueueEvents } from 'bullmq';
import { JobsModule } from '../src/jobs/jobs.module';
import { RedisModule } from '../src/redis/redis.module';
import { RedisService } from '../src/redis/redis.service';
import { redisOptions } from '../src/redis/redis.options';
import { RateLimitModule } from '../src/rate-limit/rate-limit.module';
import { RateLimitService } from '../src/rate-limit/rate-limit.service';
import { startTestRedis, stopTestRedis } from './setup-redis';

@Processor('foundation-smoke')
class SmokeWorker extends WorkerHost {
  async process(job: Job<{ value: number }>) {
    if (job.attemptsMade === 0) throw new Error('Exercise retry');
    return Promise.resolve(job.data.value * 2);
  }
}

describe('Redis foundations (real Redis)', () => {
  let moduleRef: Awaited<
    ReturnType<ReturnType<typeof Test.createTestingModule>['compile']>
  >;
  let limits: RateLimitService;
  beforeAll(async () => {
    await startTestRedis();
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        RedisModule,
        RateLimitModule,
        JobsModule,
        BullModule.registerQueue({ name: 'foundation-smoke' }),
      ],
      providers: [SmokeWorker],
    }).compile();
    await moduleRef.init();
    limits = moduleRef.get(RateLimitService);
  });
  afterAll(async () => {
    await moduleRef?.close();
    await stopTestRedis();
  });
  it('enforces a shared atomic limit under concurrent requests', async () => {
    const second = new RateLimitService(
      moduleRef.get(RedisService),
      moduleRef.get(ConfigService),
    );
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        (i % 2 ? limits : second).take([
          { scope: 'concurrency', identity: 'same', limit: 5, windowMs: 1000 },
        ]),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(15);
  });
  it('expires buckets and never refunds a later window', async () => {
    const rule = { scope: 'expiry', identity: 'same', limit: 1, windowMs: 100 };
    const [old] = await limits.take([rule]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await limits.take([rule]);
    await limits.refund(old, true);
    await expect(limits.take([rule])).rejects.toMatchObject({ retryAfter: 1 });
  });
  it('runs a BullMQ job through a worker, including a retry', async () => {
    const queue = moduleRef.get<Queue>(getQueueToken('foundation-smoke'));
    const events = new QueueEvents(queue.name, {
      connection: redisOptions(moduleRef.get(ConfigService)),
      prefix: 'staka-test:jobs',
    });
    try {
      await events.waitUntilReady();
      const job = await queue.add('double', { value: 21 });
      expect(await job.waitUntilFinished(events, 10000)).toBe(42);
    } finally {
      await events.close();
    }
  });
});
