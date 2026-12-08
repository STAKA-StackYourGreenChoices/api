import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { AccountDeletionWorker } from '../src/me/account-deletion.worker';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.service';
import { SmsSender } from '../src/otp/sms.sender';
import { StorageService } from '../src/storage/storage.service';
import { startTestDatabase, stopTestDatabase } from './setup-db';

describe('Account deletion', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let worker: AccountDeletionWorker;
  let redis: RedisService;
  const codes = new Map<string, string>();
  const remove = jest.fn<Promise<void>, [string]>();
  const password = 'Password123!';
  const phone = '+919876543211';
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
      .overrideProvider(StorageService)
      .useValue({ delete: remove })
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = moduleRef.get(PrismaService);
    worker = moduleRef.get(AccountDeletionWorker);
    redis = moduleRef.get(RedisService);
  });
  beforeEach(async () => {
    await prisma.truncateAll();
    await prisma.otpChallenge.deleteMany();
    await prisma.accountDeletionTask.deleteMany();
    await redis.client.flushdb();
    remove.mockReset().mockResolvedValue(undefined);
  });
  afterAll(async () => {
    await app?.close();
    await stopTestDatabase();
  });
  async function register() {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email: 'delete@example.com', name: 'Private name', password })
      .expect(201);
    return response.body as {
      accessToken: string;
      refreshToken: string;
      user: { id: string };
    };
  }
  const erase = (token: string, body: object) =>
    request(app.getHttpServer())
      .delete('/me')
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  async function challenge(number = phone) {
    const response = await request(app.getHttpServer())
      .post('/auth/otp/request')
      .send({ phone: number })
      .expect(200);
    return {
      challengeId: response.body.challengeId as string,
      code: codes.get(number)!,
    };
  }
  it('anonymizes, revokes tokens and tags, detaches receipts, and retries durable cleanup', async () => {
    const account = await register();
    const userId = account.user.id;
    await prisma.user.update({
      where: { id: userId },
      data: {
        phone,
        phoneVerified: true,
        profileBio: 'private',
        profileAvatarUrl: 'https://example.com/private',
        passwordResetToken: 'private-reset',
        passwordResetExpiry: new Date(),
      },
    });
    const pendingCode = await challenge();
    await prisma.otpChallenge.create({
      data: {
        userId,
        phone: '+919876543212',
        purpose: 'LINK_PHONE',
        codeHash: 'private',
        expiresAt: new Date(),
      },
    });
    const other = await prisma.user.create({
      data: { name: 'Other', email: 'other@example.com' },
    });
    const brand = await prisma.brand.create({
      data: { name: 'Deletion Brand' },
    });
    const product = await prisma.product.create({
      data: {
        gtin: '00614141000418',
        sku: 'DELETE',
        name: 'Piece',
        brandId: brand.id,
      },
    });
    const card = await prisma.digitalCard.create({
      data: { userId, productId: product.id, ownershipVerifiedAt: new Date() },
    });
    const slug = randomUUID();
    await prisma.shareLink.create({ data: { cardId: card.id, slug } });
    const claim = await prisma.ownershipClaim.create({
      data: {
        userId,
        productId: product.id,
        method: 'RECEIPT',
        brandId: brand.id,
        receiptPath: 'receipts/private.pdf',
        receiptMimeType: 'application/pdf',
        rejectionReason: 'private',
      },
    });
    await request(app.getHttpServer()).get(`/public/tags/${slug}`).expect(200);
    await erase(account.accessToken, { password }).expect(200, {
      success: true,
    });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user).toMatchObject({
      name: 'Deleted user',
      email: null,
      phone: null,
      password: null,
      profileBio: null,
      profileAvatarUrl: null,
      status: 'INACTIVE',
      role: 'USER',
      emailVerificationToken: null,
      passwordResetToken: null,
      passwordResetExpiry: null,
      phoneVerified: false,
    });
    expect(user.deletedAt).not.toBeNull();
    expect(await prisma.refreshToken.count({ where: { userId } })).toBe(0);
    expect(
      await prisma.user.findUnique({ where: { id: other.id } }),
    ).toMatchObject({ email: 'other@example.com', deletedAt: null });
    expect(
      await prisma.ownershipClaim.findUnique({ where: { id: claim.id } }),
    ).toMatchObject({
      receiptPath: null,
      receiptMimeType: null,
      rejectionReason: null,
      status: 'REJECTED',
    });
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${account.accessToken}`)
      .expect(401);
    await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: account.refreshToken })
      .expect(401);
    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'delete@example.com', password })
      .expect(401);
    await request(app.getHttpServer())
      .post('/auth/otp/verify')
      .send({ ...pendingCode, name: 'Replay' })
      .expect(401);
    await request(app.getHttpServer()).get(`/public/tags/${slug}`).expect(404);
    expect(await prisma.accountDeletionTask.count()).toBe(1);
    remove.mockRejectedValueOnce(new Error('Storage unavailable'));
    await worker.runOnce();
    expect(await prisma.accountDeletionTask.findFirst()).toMatchObject({
      attempts: 1,
    });
    await prisma.accountDeletionTask.updateMany({
      data: { availableAt: new Date(0) },
    });
    await worker.runOnce();
    expect(remove).toHaveBeenCalledWith('receipts/private.pdf');
    expect(await prisma.accountDeletionTask.count()).toBe(0);
    expect(await prisma.otpChallenge.count({ where: { userId } })).toBe(0);
  });
  it('accepts a fresh OTP for the current verified phone of a passwordless user', async () => {
    const signup = await request(app.getHttpServer())
      .post('/auth/otp/verify')
      .send({ ...(await challenge()), name: 'Phone only' })
      .expect(200);
    await redis.client.flushdb();
    const code = await challenge();
    await erase(signup.body.accessToken as string, code).expect(200);
    await request(app.getHttpServer())
      .post('/auth/otp/verify')
      .send({ ...code, name: 'Replay' })
      .expect(401);
  });
  it('rejects another phone, expired codes and wrong passwords without deleting data', async () => {
    const account = await register();
    await prisma.user.update({
      where: { id: account.user.id },
      data: { phone, phoneVerified: true },
    });
    await erase(account.accessToken, await challenge('+919876543212')).expect(
      401,
    );
    const code = await challenge();
    await prisma.otpChallenge.update({
      where: { id: code.challengeId },
      data: { expiresAt: new Date(0) },
    });
    await erase(account.accessToken, code).expect(401);
    await erase(account.accessToken, { password: 'wrong' }).expect(401);
    expect(
      await prisma.user.findUnique({ where: { id: account.user.id } }),
    ).toMatchObject({ deletedAt: null });
    expect(await prisma.accountDeletionTask.count()).toBe(0);
  });
  it('requires authentication and exactly one complete confirmation method', async () => {
    await request(app.getHttpServer())
      .delete('/me')
      .send({ password })
      .expect(401);
    const account = await register();
    for (const body of [
      {},
      { challengeId: randomUUID() },
      { password, code: '123456' },
      { password, challengeId: randomUUID(), code: '123456' },
      { password: null },
    ])
      await erase(account.accessToken, body).expect(400);
  });
  it('limits wrong confirmations and returns Retry-After', async () => {
    const account = await register();
    for (let n = 0; n < 5; n++)
      await erase(account.accessToken, { password: 'wrong' }).expect(401);
    const response = await erase(account.accessToken, { password }).expect(429);
    expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
  });
  it('serializes simultaneous deletions and schedules cleanup once', async () => {
    const account = await register();
    const results = await Promise.all([
      erase(account.accessToken, { password }),
      erase(account.accessToken, { password }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await prisma.accountDeletionTask.count()).toBe(1);
  });
});
