import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.service';
import { SmsSender } from '../src/otp/sms.sender';
import { startTestDatabase, stopTestDatabase } from './setup-db';

describe('Phone OTP sign-in (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let redis: RedisService;
  const codes = new Map<string, string>();
  const phone = '+919876543210';
  beforeAll(async () => {
    await startTestDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SmsSender)
      .useValue({
        sendCode: (number: string, code: string) => {
          codes.set(number, code);
          return Promise.resolve();
        },
      })
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = moduleRef.get(PrismaService);
    redis = moduleRef.get(RedisService);
  });
  beforeEach(async () => {
    await prisma.truncateAll();
    await prisma.otpChallenge.deleteMany();
    await redis.client.flushdb();
    codes.clear();
  });
  afterAll(async () => {
    await app?.close();
    await stopTestDatabase();
  });
  async function challenge(number = phone) {
    const result = await request(app.getHttpServer())
      .post('/auth/otp/request')
      .send({ phone: number })
      .expect(200);
    expect(result.body).toEqual({
      challengeId: expect.any(String),
      expiresInSeconds: 300,
      resendInSeconds: 30,
    });
    return {
      challengeId: result.body.challengeId as string,
      code: codes.get(number)!,
    };
  }
  const verify = (data: object) =>
    request(app.getHttpServer()).post('/auth/otp/verify').send(data);
  it('requires a name for a new number, signs in, and consumes the code once', async () => {
    const code = await challenge();
    expect((await verify(code).expect(200)).body).toEqual({
      result: 'NAME_REQUIRED',
    });
    const response = await verify({ ...code, name: 'Phone User' }).expect(200);
    expect(response.body).toMatchObject({
      result: 'SIGNED_IN',
      isNewUser: true,
      user: { email: null, phone, phoneVerified: true, hasPassword: false },
    });
    expect(response.body.user).not.toHaveProperty('password');
    expect(
      await prisma.pointsEntry.count({
        where: {
          userId: response.body.user.id as string,
          ruleKey: 'PHONE_VERIFIED',
        },
      }),
    ).toBe(1);
    const stored = await prisma.otpChallenge.findUniqueOrThrow({
      where: { id: code.challengeId },
    });
    expect(stored.codeHash).not.toBe(code.code);
    expect(stored.consumedAt).not.toBeNull();
    await verify({ ...code, name: 'Replay' }).expect(401);
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${response.body.accessToken}`)
      .expect(200)
      .expect(({ body }) => {
        expect(body.hasPassword).toBe(false);
      });
    await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: response.body.refreshToken })
      .expect(201)
      .expect(({ body }) => {
        expect(body.user.email).toBeNull();
        expect(body.user.hasPassword).toBe(false);
      });
  });
  it('signs an existing user in without changing their name', async () => {
    await prisma.user.create({ data: { name: 'Existing', phone } });
    const response = await verify({
      ...(await challenge()),
      name: 'Ignored',
    }).expect(200);
    expect(response.body).toMatchObject({
      isNewUser: false,
      user: { name: 'Existing', phoneVerified: true },
    });
    expect(await prisma.user.count()).toBe(1);
  });
  it('persists five wrong attempts and blocks further verification', async () => {
    const code = await challenge();
    const wrong = code.code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++)
      await verify({ ...code, code: wrong }).expect(401);
    const blocked = await verify({ ...code, name: 'Blocked' }).expect(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(
      (
        await prisma.otpChallenge.findUniqueOrThrow({
          where: { id: code.challengeId },
        })
      ).attempts,
    ).toBe(5);
    expect(await prisma.user.count()).toBe(0);
  });
  it('rejects expiry and suspended accounts', async () => {
    const code = await challenge();
    await prisma.otpChallenge.update({
      where: { id: code.challengeId },
      data: { expiresAt: new Date(0) },
    });
    await verify({ ...code, name: 'Expired' }).expect(401);
    await redis.client.flushdb();
    await prisma.user.create({
      data: { name: 'Blocked', phone, status: 'BLOCKED' },
    });
    await verify(await challenge()).expect(401);
  });
  it('enforces resend cooldown and invalidates an earlier code', async () => {
    const first = await challenge();
    const blocked = await request(app.getHttpServer())
      .post('/auth/otp/request')
      .send({ phone })
      .expect(429);
    expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(30);
    await redis.client.flushdb();
    const second = await challenge();
    await verify({ ...first, name: 'Old' }).expect(401);
    await verify({ ...second, name: 'New' }).expect(200);
  });
  it('enforces the per-phone hourly limit independently of cooldown', async () => {
    for (let i = 0; i < 5; i++) {
      await challenge();
      // Expire only the short-lived cooldown bucket in this disposable Redis.
      for (const key of await redis.client.keys('*'))
        if ((await redis.client.pttl(key)) <= 30000)
          await redis.client.del(key);
    }
    await request(app.getHttpServer())
      .post('/auth/otp/request')
      .send({ phone })
      .expect(429);
  });
  it('enforces the per-IP hourly limit even with forged forwarded headers', async () => {
    for (let i = 0; i < 20; i++)
      await challenge(`+91900000${String(i).padStart(4, '0')}`);
    await request(app.getHttpServer())
      .post('/auth/otp/request')
      .set('X-Forwarded-For', '198.51.100.8')
      .send({ phone })
      .expect(429);
  });
  it('allows only one token issuance for concurrent code verification', async () => {
    const code = await challenge();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => verify({ ...code, name: 'Concurrent' })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 401, 401, 401]);
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.refreshToken.count()).toBe(1);
  });
  it('rejects malformed input before sending codes', async () => {
    await request(app.getHttpServer())
      .post('/auth/otp/request')
      .send({ phone: '9876543210' })
      .expect(400);
    await verify({ challengeId: 'invalid', code: '12345' }).expect(400);
    expect(codes.size).toBe(0);
  });
});
