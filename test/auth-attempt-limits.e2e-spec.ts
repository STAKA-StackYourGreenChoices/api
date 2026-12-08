import { INestApplication, Controller, Get, Req } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { clientIp } from '../src/common/client-ip';
import { Public } from '../src/auth/decorators/public.decorator';
import { RedisService } from '../src/redis/redis.service';
import { startTestDatabase, stopTestDatabase } from './setup-db';

@Controller('test-ip')
class IpController {
  @Public() @Get() get(@Req() req: Request) {
    return { ip: clientIp(req) };
  }
}

describe('Authentication attempts (e2e)', () => {
  let app: INestApplication<App>;
  let redis: RedisService;
  let token: string;
  const email = 'attempts@example.com';
  const password = 'Password123!';
  beforeAll(async () => {
    await startTestDatabase();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [IpController],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    redis = moduleRef.get(RedisService);
    const result = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password, name: 'Attempts' })
      .expect(201);
    token = result.body.accessToken;
  });
  beforeEach(async () => {
    await redis.client.flushdb();
  });
  afterAll(async () => {
    await app?.close();
    await stopTestDatabase();
  });
  const login = (pass = 'WrongPassword!', address = email) =>
    request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: address, password: pass });
  it('blocks after ten failures, returns Retry-After, and isolates emails', async () => {
    for (let i = 0; i < 10; i++) await login().expect(401);
    const blocked = await login(password).expect(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.body.message).toContain('Too many attempts. Please wait');
    await login('WrongPassword!', 'other@example.com').expect(401);
  });
  it('clears wrong-password attempts after success', async () => {
    for (let i = 0; i < 9; i++) await login().expect(401);
    await login(password).expect(201);
    for (let i = 0; i < 10; i++) await login().expect(401);
    await login().expect(429);
  });
  it('limits forgot-password and verification sends to three', async () => {
    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer())
        .post('/auth/forgot-password')
        .send({ email: 'unknown@example.com' })
        .expect(200);
      await request(app.getHttpServer())
        .post('/auth/resend-verification')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
    }
    await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ email: 'unknown@example.com' })
      .expect(429);
    await request(app.getHttpServer())
      .post('/auth/resend-verification')
      .set('Authorization', `Bearer ${token}`)
      .expect(429);
  });
  it('limits wrong current-password attempts to five', async () => {
    for (let i = 0; i < 5; i++)
      await request(app.getHttpServer())
        .post('/auth/change-password')
        .set('Authorization', `Bearer ${token}`)
        .send({ currentPassword: 'WrongPassword!', newPassword: password })
        .expect(401);
    await request(app.getHttpServer())
      .post('/auth/change-password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: password, newPassword: password })
      .expect(429);
  });
  it('ignores untrusted forwarded headers and trusts only the nearest forwarded address', async () => {
    const direct = await request(app.getHttpServer())
      .get('/test-ip')
      .set('X-Forwarded-For', '198.51.100.7')
      .expect(200);
    expect(direct.body.ip).toBe('127.0.0.1');
    process.env.TRUSTED_PROXY_IPS = '127.0.0.1,::1';
    configureApp(app);
    try {
      const proxied = await request(app.getHttpServer())
        .get('/test-ip')
        .set('X-Forwarded-For', '198.51.100.99, 198.51.100.7')
        .expect(200);
      expect(proxied.body.ip).toBe('198.51.100.7');
    } finally {
      process.env.TRUSTED_PROXY_IPS = '';
      configureApp(app);
    }
  });
});
