import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { BrandStatus, Role } from '../generated/prisma';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { VoucherExpiryJob } from '../src/rewards/voucher-expiry.job';
import { startTestDatabase, stopTestDatabase } from './setup-db';

const PASSWORD = 'Password123!';

describe('Rewards and vouchers (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let expiry: VoucherExpiryJob;
  let owner: string;
  let admin: string;
  let shopper: { token: string; id: string };
  let brandId: string;

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) =>
      http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string) =>
      http().post(url).set('Authorization', `Bearer ${token}`),
    patch: (url: string) =>
      http().patch(url).set('Authorization', `Bearer ${token}`),
    delete: (url: string) =>
      http().delete(url).set('Authorization', `Bearer ${token}`),
  });
  const register = async (email: string) => {
    const res = await http()
      .post('/auth/register')
      .send({ email, name: 'Test', password: PASSWORD })
      .expect(201);
    return { token: res.body.accessToken as string, id: res.body.user.id };
  };
  /** Tops the balance up to `points` with a real ledger credit. */
  const givePoints = async (userId: string, points: number) => {
    const { pointsBalance } = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    const delta = points - pointsBalance;
    if (delta <= 0) return;
    await prisma.pointsEntry.create({
      data: {
        userId,
        actionKey: `test:${randomUUID()}`,
        amount: delta,
        remaining: delta,
      },
    });
    await prisma.user.update({
      where: { id: userId },
      data: { pointsBalance: points },
    });
  };
  const csv = (...lines: string[]) => Buffer.from(lines.join('\n'));
  const createReward = async (body: Record<string, unknown> = {}) => {
    const res = await as(owner)
      .post(`/brand/${brandId}/rewards`)
      .send({ title: '₹500 off', pointsCost: 300, status: 'ACTIVE', ...body })
      .expect(201);
    return res.body.id as string;
  };
  const redeem = (
    id: string,
    key: string = randomUUID(),
    token = shopper.token,
  ) => as(token).post(`/rewards/${id}/redeem`).set('Idempotency-Key', key);

  beforeAll(async () => {
    process.env.VOUCHER_EXPIRY_INTERVAL_MINUTES = '0';
    await startTestDatabase();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = moduleRef.get(PrismaService);
    expiry = moduleRef.get(VoucherExpiryJob);
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await stopTestDatabase();
  });

  beforeEach(async () => {
    await prisma.truncateAll();
    const ownerUser = await register('owner@terra.example');
    const adminUser = await register('admin@staka.example');
    await prisma.user.update({
      where: { id: adminUser.id },
      data: { role: Role.ADMIN },
    });
    owner = ownerUser.token;
    admin = adminUser.token;
    shopper = await register('shopper@example.com');
    brandId = (
      await prisma.brand.create({ data: { name: 'Terra', status: 'ACTIVE' } })
    ).id;
    await prisma.brandMember.create({
      data: { brandId, userId: ownerUser.id, role: 'OWNER' },
    });
  });

  it('lets a brand add codes, encrypted, and reports stock', async () => {
    const id = await createReward();
    const report = await as(owner)
      .post(`/brand/${brandId}/rewards/${id}/codes`)
      .attach(
        'file',
        csv(
          'code,expires_at',
          'TERRA-AAA1,',
          'TERRA-AAA2,2030-01-01',
          'TERRA-AAA1,',
          'no spaces allowed,',
          'TERRA-OLD,2020-01-01',
        ),
        'codes.csv',
      )
      .expect(200);
    expect(report.body).toMatchObject({ added: 2, duplicates: 1 });
    expect(report.body.errors.map((e: { row: number }) => e.row)).toEqual([
      5, 6,
    ]);

    const again = await as(owner)
      .post(`/brand/${brandId}/rewards/${id}/codes`)
      .attach('file', csv('code', 'TERRA-AAA2'), 'codes.csv')
      .expect(200);
    expect(again.body).toMatchObject({ added: 0, duplicates: 1 });

    const stored = await prisma.voucherCode.findMany();
    expect(stored.map((c) => c.codeEncrypted).join()).not.toContain(
      'TERRA-AAA',
    );
    expect(stored.map((c) => c.last4).sort()).toEqual(['AAA1', 'AAA2']);

    const managed = await as(owner)
      .get(`/brand/${brandId}/rewards/${id}`)
      .expect(200);
    expect(managed.body.stock).toEqual({
      total: 2,
      available: 2,
      redeemed: 0,
      expired: 0,
    });
  });

  it('redeems once per Idempotency-Key, spends points and hands over the code', async () => {
    const id = await createReward();
    await as(owner)
      .post(`/brand/${brandId}/rewards/${id}/codes`)
      .attach('file', csv('code', 'CODE-ONE1', 'CODE-TWO2'), 'codes.csv')
      .expect(200);
    await givePoints(shopper.id, 500);

    const catalog = await as(shopper.token).get('/rewards').expect(200);
    expect(catalog.body).toEqual([
      expect.objectContaining({
        id,
        inStock: true,
        brand: expect.objectContaining({ name: 'Terra' }),
      }),
    ]);

    await as(shopper.token).post(`/rewards/${id}/redeem`).expect(400);
    const key = randomUUID();
    const first = await redeem(id, key).expect(201);
    expect(first.body).toMatchObject({ pointsSpent: 300, balance: 200 });
    expect(first.body.code).toMatch(/^CODE-/);

    // A retry with the same key returns the same redemption and spends nothing.
    const retry = await redeem(id, key).expect(200);
    expect(retry.body).toMatchObject({
      id: first.body.id,
      code: first.body.code,
      balance: 200,
    });

    // One per shopper by default.
    await redeem(id).expect(409);
    const mine = await as(shopper.token).get('/me/redemptions').expect(200);
    expect(mine.body).toHaveLength(1);
    expect(
      await prisma.pointsEntry.count({
        where: { userId: shopper.id, amount: { lt: 0 } },
      }),
    ).toBe(1);

    const stats = await as(owner)
      .get(`/brand/${brandId}/rewards/${id}/stats`)
      .expect(200);
    expect(stats.body).toMatchObject({
      redemptions: 1,
      pointsSpent: 300,
      uniqueShoppers: 1,
      stock: { available: 1, redeemed: 1 },
    });
  });

  it('answers 422 without enough points and 409 when out of stock', async () => {
    const id = await createReward({ maxPerUser: 5 });
    await as(owner)
      .post(`/brand/${brandId}/rewards/${id}/codes`)
      .attach('file', csv('code', 'ONLY-ONE1'), 'codes.csv')
      .expect(200);

    await givePoints(shopper.id, 100);
    const short = await redeem(id).expect(422);
    expect(short.body.message).toContain('Not enough points');
    expect(
      await prisma.voucherCode.count({ where: { status: 'AVAILABLE' } }),
    ).toBe(1);

    await givePoints(shopper.id, 1000);
    await redeem(id).expect(201);
    const out = await redeem(id).expect(409);
    expect(out.body.message).toContain('out of stock');
    const after = await as(shopper.token).get(`/rewards/${id}`).expect(200);
    expect(after.body.inStock).toBe(false);
  });

  it('never hands out two codes to concurrent requests with one key', async () => {
    const id = await createReward();
    await as(owner)
      .post(`/brand/${brandId}/rewards/${id}/codes`)
      .attach(
        'file',
        csv('code', 'RACE-0001', 'RACE-0002', 'RACE-0003'),
        'codes.csv',
      )
      .expect(200);
    await givePoints(shopper.id, 900);
    const key = randomUUID();
    const results = await Promise.all([
      redeem(id, key),
      redeem(id, key),
      redeem(id, key),
    ]);
    const ids = new Set(results.map((r) => r.body.id as string));
    expect(ids.size).toBe(1);
    expect(await prisma.redemption.count()).toBe(1);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: shopper.id } }))
        .pointsBalance,
    ).toBe(600);
  });

  it('hides drafts, rewards STAKA switched off, and suspended brands', async () => {
    const draft = await createReward({ status: 'DRAFT' });
    const live = await createReward({ title: 'Free tote' });
    await as(shopper.token).get(`/rewards/${draft}`).expect(404);

    await as(owner)
      .post(`/admin/rewards/${live}/deactivate`)
      .send({ reason: 'Misleading' })
      .expect(403);
    await as(admin)
      .post(`/admin/rewards/${live}/deactivate`)
      .send({ reason: 'Misleading terms' })
      .expect(200);
    expect((await as(shopper.token).get('/rewards').expect(200)).body).toEqual(
      [],
    );
    const blocked = await as(owner)
      .patch(`/brand/${brandId}/rewards/${live}`)
      .send({ status: 'ACTIVE' })
      .expect(403);
    expect(blocked.body.message).toContain('Misleading terms');
    const all = await as(admin)
      .get(`/admin/rewards?brandId=${brandId}`)
      .expect(200);
    expect(all.body).toHaveLength(2);

    await as(admin).post(`/admin/rewards/${live}/reactivate`).expect(200);
    expect(
      (await as(shopper.token).get('/rewards').expect(200)).body,
    ).toHaveLength(1);
    await prisma.brand.update({
      where: { id: brandId },
      data: { status: BrandStatus.SUSPENDED },
    });
    expect((await as(shopper.token).get('/rewards').expect(200)).body).toEqual(
      [],
    );
  });

  it('keeps rewards private to the brand, archives used ones and expires codes', async () => {
    const id = await createReward();
    const rival = await register('rival@loop.example');
    await as(rival.token).get(`/brand/${brandId}/rewards`).expect(404);

    await as(owner)
      .post(`/brand/${brandId}/rewards/${id}/codes`)
      .attach(
        'file',
        csv(
          'code,expires_at',
          'SOON-0001,2026-12-31T00:00:00Z',
          'LATER-001,2031-01-01',
        ),
        'codes.csv',
      )
      .expect(200);
    expect(await expiry.run(new Date('2027-01-01'))).toBe(1);

    await givePoints(shopper.id, 300);
    const got = await redeem(id).expect(201);
    expect(got.body.code).toBe('LATER-001');

    await as(owner).delete(`/brand/${brandId}/rewards/${id}`).expect(204);
    const archived = await prisma.reward.findUniqueOrThrow({ where: { id } });
    expect(archived.status).toBe('ARCHIVED');
    const unused = await createReward({ title: 'Unused' });
    await as(owner).delete(`/brand/${brandId}/rewards/${unused}`).expect(204);
    expect(await prisma.reward.count({ where: { id: unused } })).toBe(0);
  });
});
