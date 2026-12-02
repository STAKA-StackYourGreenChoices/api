import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { PushSender } from '../src/notifications/push.sender';
import { startTestDatabase, stopTestDatabase } from './setup-db';
describe('Notifications', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let notifications: NotificationsService;
  const send = jest.fn().mockResolvedValue([]);
  beforeAll(async () => {
    await startTestDatabase();
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PushSender)
      .useValue({ send })
      .compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = module.get(PrismaService);
    notifications = module.get(NotificationsService);
  });
  afterAll(async () => {
    await app?.close();
    await stopTestDatabase();
  });
  it('scopes the inbox, retries delivery and removes device secrets on deletion', async () => {
    const register = async (email: string) =>
      (
        await request(app.getHttpServer())
          .post('/auth/register')
          .send({ email, name: 'User', password: 'Password123!' })
          .expect(201)
      ).body as { accessToken: string; user: { id: string } };
    const user = await register('notify@example.com');
    const other = await register('other@example.com');
    await request(app.getHttpServer())
      .post('/me/devices')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ token: 'private-device-token', platform: 'android' })
      .expect(201);
    const row = await notifications.enqueue(
      user.user.id,
      'TEST',
      'Title',
      'Body',
      'once',
    );
    await notifications.enqueue(user.user.id, 'TEST', 'Title', 'Body', 'once');
    expect(await prisma.notification.count()).toBe(1);
    await request(app.getHttpServer())
      .patch(`/me/notifications/${row!.id}/read`)
      .set('Authorization', `Bearer ${other.accessToken}`)
      .expect(404);
    send.mockRejectedValueOnce(new Error('Offline'));
    await notifications.runOnce();
    expect(
      (await prisma.notification.findUniqueOrThrow({ where: { id: row!.id } }))
        .deliveredAt,
    ).toBeNull();
    await prisma.notification.updateMany({
      data: { availableAt: new Date(0) },
    });
    await notifications.runOnce();
    expect(
      (await prisma.notification.findUniqueOrThrow({ where: { id: row!.id } }))
        .deliveredAt,
    ).not.toBeNull();
    await request(app.getHttpServer())
      .post('/me/notifications/read-all')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(201);
    const exported = await request(app.getHttpServer())
      .get('/me/export')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);
    expect(exported.body.notifications).toHaveLength(1);
    expect(JSON.stringify(exported.body)).not.toContain('private-device-token');
    await request(app.getHttpServer())
      .delete('/me')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ password: 'Password123!' })
      .expect(200);
    expect(await prisma.deviceToken.count()).toBe(0);
    expect(await prisma.notification.count()).toBe(0);
  });
  it('batches a closed hour of claims once and honors brand notification preferences', async () => {
    const owner = await prisma.user.create({ data: { name: 'Brand owner' } });
    const muted = await prisma.user.create({
      data: {
        name: 'Muted member',
        notificationSettings: { create: { brandClaims: false } },
      },
    });
    const shopper = await prisma.user.create({ data: { name: 'Shopper' } });
    const brand = await prisma.brand.create({
      data: {
        name: 'Claims batch',
        status: 'ACTIVE',
        members: {
          create: [
            { userId: owner.id, role: 'OWNER' },
            { userId: muted.id, role: 'MEMBER' },
          ],
        },
      },
    });
    const product = await prisma.product.create({
      data: {
        name: 'Batch piece',
        brandId: brand.id,
        sku: 'BATCH',
        gtin: '00614141000418',
      },
    });
    const hour = new Date();
    hour.setUTCMinutes(0, 0, 0);
    hour.setUTCHours(hour.getUTCHours() - 1);
    await prisma.ownershipClaim.createMany({
      data: [owner.id, shopper.id].map((userId) => ({
        userId,
        productId: product.id,
        brandId: brand.id,
        method: 'RECEIPT' as const,
        status: 'PENDING' as const,
        createdAt: hour,
      })),
    });
    await notifications.batchClaims();
    await notifications.batchClaims();
    const jobs = await prisma.notification.findMany({
      where: { kind: 'BRAND_CLAIMS' },
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      userId: owner.id,
      body: '2 claim(s) are waiting for your brand to review.',
    });
  });
});
