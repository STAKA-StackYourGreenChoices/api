import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { PointsService } from '../src/points/points.service';
import { EventsService } from '../src/events/events.service';
import { SharingService } from '../src/sharing/sharing.service';
import { startTestDatabase, stopTestDatabase } from './setup-db';
describe('Reward ledger', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let points: PointsService;
  beforeAll(async () => {
    await startTestDatabase();
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = module.get(PrismaService);
    points = module.get(PointsService);
  });
  afterAll(async () => {
    await app?.close();
    await stopTestDatabase();
  });
  it('serializes duplicate awards and caps, expires unspent credits and reverses once', async () => {
    const user = await prisma.user.create({ data: { name: 'Ledger' } });
    await prisma.rewardRule.update({
      where: { key: 'PIECE_VERIFIED' },
      data: { points: 10, dailyCap: 15 },
    });
    const earned = await Promise.all(
      [1, 2].map(() => points.earn(user.id, 'PIECE_VERIFIED', 'same', 'brand')),
    );
    expect(earned[0]!.id).toBe(earned[1]!.id);
    const second = await points.earn(
      user.id,
      'PIECE_VERIFIED',
      'second',
      'brand',
    );
    expect(second!.amount).toBe(5);
    expect((await points.history(user.id)).balance).toBe(15);
    await prisma.$transaction((tx) => points.spend(user.id, 4, 'redeem', tx));
    await prisma.pointsEntry.updateMany({
      where: { userId: user.id, amount: { gt: 0 } },
      data: { expiresAt: new Date(0) },
    });
    expect((await points.history(user.id)).balance).toBe(0);
    await points.reverse(earned[0]!.id, 'Ownership overturned');
    await points.reverse(earned[0]!.id, 'Ownership overturned');
    expect((await points.history(user.id)).balance).toBe(-4);
    const sum = await prisma.pointsEntry.aggregate({
      where: { userId: user.id },
      _sum: { amount: true },
    });
    expect(sum._sum.amount).toBe(-4);
  });
  it('audits idempotent admin adjustments and erases the ledger on account deletion', async () => {
    const register = async (email: string) =>
      (
        await request(app.getHttpServer())
          .post('/auth/register')
          .send({ email, name: 'User', password: 'Password123!' })
          .expect(201)
      ).body as { accessToken: string; user: { id: string } };
    const user = await register('points@example.com');
    const admin = await register('points-admin@example.com');
    await prisma.user.update({
      where: { id: admin.user.id },
      data: { role: 'ADMIN' },
    });
    const adjustment = {
      amount: 20,
      reason: 'Support correction',
      requestId: randomUUID(),
    };
    const adjust = (body: object) =>
      request(app.getHttpServer())
        .post(`/admin/users/${user.user.id}/points`)
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send(body);
    await adjust(adjustment).expect(201);
    await adjust(adjustment).expect(201);
    await adjust({ ...adjustment, amount: 21 }).expect(409);
    const debit = {
      amount: -5,
      reason: 'Support correction',
      requestId: randomUUID(),
    };
    await adjust(debit).expect(201);
    await adjust(debit).expect(201);
    const history = await request(app.getHttpServer())
      .get('/me/points')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);
    expect(history.body.balance).toBe(15);
    expect(
      await prisma.auditLog.count({
        where: { entityId: user.user.id, action: 'points.adjusted' },
      }),
    ).toBe(2);
    await request(app.getHttpServer())
      .get('/admin/reward-rules')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .patch('/admin/reward-rules/UNKNOWN')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({ points: 1, dailyCap: 100, enabled: true })
      .expect(404);
    await request(app.getHttpServer())
      .delete('/me')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ password: 'Password123!' })
      .expect(200);
    expect(
      await prisma.pointsEntry.count({ where: { userId: user.user.id } }),
    ).toBe(0);
  });
  it('awards verified pieces, first shares and ten-view milestones only once', async () => {
    const user = await prisma.user.create({ data: { name: 'Sharer' } });
    const brand = await prisma.brand.create({
      data: { name: 'Reward brand', status: 'ACTIVE' },
    });
    const product = await prisma.product.create({
      data: {
        name: 'Reward piece',
        brandId: brand.id,
        sku: 'POINTS',
        gtin: '00614141000418',
      },
    });
    const card = await prisma.digitalCard.create({
      data: {
        userId: user.id,
        productId: product.id,
        ownershipVerifiedAt: new Date(),
      },
    });
    await prisma.rewardRule.update({
      where: { key: 'PIECE_VERIFIED' },
      data: { dailyCap: 100 },
    });
    await points.pieceVerified(user.id, product.id);
    await points.pieceVerified(user.id, product.id);
    const sharing = app.get(SharingService);
    const actor = { id: user.id, role: user.role, email: user.email };
    const link = await sharing.share(card.id, actor);
    await sharing.share(card.id, actor);
    const events = app.get(EventsService);
    for (let index = 1; index <= 10; index++)
      await events.view(link.slug, `192.0.2.${index}`);
    await events.view(link.slug, '192.0.2.10');
    await points.reconcile();
    expect((await points.history(user.id)).balance).toBe(16);
    expect(await prisma.pointsEntry.count({ where: { userId: user.id } })).toBe(
      3,
    );
    await sharing.revoke(card.id, actor);
    await sharing.share(card.id, actor);
    expect((await points.history(user.id)).balance).toBe(16);
  });
});
