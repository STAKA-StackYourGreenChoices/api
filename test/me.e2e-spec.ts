import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import * as bcrypt from 'bcryptjs';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.service';
import { SmsSender } from '../src/otp/sms.sender';
import { startTestDatabase, stopTestDatabase } from './setup-db';

describe('Account sign-in methods (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let redis: RedisService;
  let token: string;
  let userId: string;
  const codes = new Map<string, string>();
  const phone = '+919800000001';
  const nextPhone = '+919800000002';
  const password = 'Password123!';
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
    const challenge = await request(app.getHttpServer())
      .post('/auth/otp/request')
      .send({ phone })
      .expect(200);
    const response = await request(app.getHttpServer())
      .post('/auth/otp/verify')
      .send({
        challengeId: challenge.body.challengeId,
        code: codes.get(phone),
        name: 'Phone User',
      })
      .expect(200);
    token = response.body.accessToken;
    userId = response.body.user.id;
  });
  afterAll(async () => {
    await app?.close();
    await stopTestDatabase();
  });
  const post = (path: string, data: object, accessToken = token) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${accessToken}`)
      .send(data);
  const remove = () =>
    request(app.getHttpServer())
      .delete('/me/phone')
      .set('Authorization', `Bearer ${token}`);
  async function link(number = nextPhone) {
    const challenge = await post('/me/phone', { phone: number }).expect(200);
    return {
      challengeId: challenge.body.challengeId as string,
      code: codes.get(number)!,
    };
  }
  it('adds a phone only after verification and preserves the old number until then', async () => {
    const code = await link();
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).phone,
    ).toBe(phone);
    const response = await post('/me/phone/verify', code).expect(200);
    expect(response.body).toMatchObject({
      phone: nextPhone,
      phoneVerified: true,
      hasPassword: false,
    });
    expect(response.body).not.toHaveProperty('password');
    await post('/me/phone/verify', code).expect(401);
  });
  it('binds link codes to the user and purpose', async () => {
    const code = await link();
    const other = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email: 'other@example.com', password, name: 'Other' })
      .expect(201);
    await post(
      '/me/phone/verify',
      code,
      other.body.accessToken as string,
    ).expect(401);
    await request(app.getHttpServer())
      .post('/auth/otp/verify')
      .send(code)
      .expect(401);
    await post('/me/phone/verify', code).expect(200);
    const signin = await request(app.getHttpServer())
      .post('/auth/otp/request')
      .send({ phone: '+919800000003' })
      .expect(200);
    await post('/me/phone/verify', {
      challengeId: signin.body.challengeId,
      code: codes.get('+919800000003'),
    }).expect(401);
  });
  it('rejects an already owned number at request and verification time', async () => {
    const code = await link();
    await prisma.user.create({
      data: { name: 'Owner', phone: nextPhone, phoneVerified: true },
    });
    await post('/me/phone', { phone: nextPhone }).expect(409);
    await post('/me/phone/verify', code).expect(409);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).phone,
    ).toBe(phone);
  });
  it('does not remove the only sign-in method; supports adding email and password', async () => {
    await remove().expect(400);
    await post('/me/email', { email: ' PHONE@Example.com ' }).expect(200);
    let user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.email).toBe('phone@example.com');
    expect(user.emailVerified).toBe(false);
    expect(user.emailVerificationToken).toEqual(expect.any(String));
    await remove().expect(400);
    await post('/me/password', { newPassword: password }).expect(200);
    user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(await bcrypt.compare(password, user.password!)).toBe(true);
    expect(await prisma.refreshToken.count({ where: { userId } })).toBe(0);
    await post('/auth/verify-email', {
      token: user.emailVerificationToken,
    }).expect(201);
    await remove().expect(200);
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'phone@example.com', password })
      .expect(201);
    expect(login.body.user).toMatchObject({
      phone: null,
      phoneVerified: false,
      hasPassword: true,
      emailVerified: true,
    });
  });
  it('does not treat a password without an email as a second sign-in method', async () => {
    await post('/me/password', { newPassword: password }).expect(200);
    await remove().expect(400);
  });
  it('cannot overwrite existing email or password through setup endpoints', async () => {
    await post('/me/email', { email: 'first@example.com' }).expect(200);
    await post('/me/email', { email: 'replacement@example.com' }).expect(409);
    await post('/me/password', { newPassword: password }).expect(200);
    await post('/me/password', { newPassword: 'Replacement123!' }).expect(409);
    await post('/auth/change-password', {
      currentPassword: password,
      newPassword: 'Replacement123!',
    }).expect(201);
  });
  it('rejects duplicate email, including legacy case variants', async () => {
    await prisma.user.create({
      data: { name: 'Other', email: 'Existing@Example.com' },
    });
    await post('/me/email', { email: 'existing@example.com' }).expect(409);
  });
  it('cannot bypass verification or remove the final sign-in method through profile editing', async () => {
    for (const body of [
      { phone: null },
      { phone: nextPhone },
      { email: 'bypass@example.com' },
    ]) {
      await request(app.getHttpServer())
        .patch(`/users/${userId}`)
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(400);
    }
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).phone,
    ).toBe(phone);
  });
  it('rejects requests without authentication and malformed credentials', async () => {
    for (const path of [
      '/me/phone',
      '/me/phone/verify',
      '/me/email',
      '/me/password',
    ])
      await request(app.getHttpServer()).post(path).send({}).expect(401);
    await request(app.getHttpServer()).delete('/me/phone').expect(401);
    await post('/me/password', { newPassword: 'short' }).expect(400);
    await post('/me/password', { newPassword: '😀'.repeat(30) }).expect(400);
    await post('/me/email', { email: null }).expect(400);
    await post('/me/phone', { phone: 'not-a-phone' }).expect(400);
  });
  it('handles legacy email-only flows on phone-only accounts without a server error', async () => {
    await post('/auth/change-password', {
      currentPassword: password,
      newPassword: password,
    }).expect(401);
    await post('/auth/resend-verification', {}).expect(401);
    await post('/me/email', { email: 'nopassword@example.com' }).expect(200);
    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'nopassword@example.com', password })
      .expect(401);
  });
  it('allows only one concurrent first-password setup', async () => {
    const results = await Promise.all([
      post('/me/password', { newPassword: password }),
      post('/me/password', { newPassword: 'SecondPassword123!' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });
  it('serializes phone removal with sign-in verification', async () => {
    await prisma.user.update({
      where: { id: userId },
      data: {
        email: 'unlink@example.com',
        password: await bcrypt.hash(password, 10),
      },
    });
    await redis.client.flushdb();
    const challenge = await request(app.getHttpServer())
      .post('/auth/otp/request')
      .send({ phone })
      .expect(200);
    const results = await Promise.all([
      request(app.getHttpServer())
        .post('/auth/otp/verify')
        .send({
          challengeId: challenge.body.challengeId,
          code: codes.get(phone),
        }),
      remove(),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(
      await prisma.user.findUniqueOrThrow({ where: { id: userId } }),
    ).toMatchObject({ phone: null, phoneVerified: false });
  });

  it('fails closed before sending a code when Redis is unavailable', async () => {
    const unavailable = jest
      .spyOn(redis.client, 'eval')
      .mockRejectedValueOnce(new Error('Redis unavailable'));
    try {
      await request(app.getHttpServer())
        .post('/auth/otp/request')
        .send({ phone: nextPhone })
        .expect(503);
      expect(codes.has(nextPhone)).toBe(false);
      expect(
        await prisma.otpChallenge.count({ where: { phone: nextPhone } }),
      ).toBe(0);
    } finally {
      unavailable.mockRestore();
    }
  });

  it('persists wrong link-code attempts and enforces the same five-try limit', async () => {
    const code = await link();
    for (let i = 0; i < 5; i++)
      await post('/me/phone/verify', {
        ...code,
        code: code.code === '000000' ? '111111' : '000000',
      }).expect(401);
    await post('/me/phone/verify', code).expect(429);
  });
});
