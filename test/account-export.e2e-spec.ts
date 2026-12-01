import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { startTestDatabase, stopTestDatabase } from './setup-db';

describe('Account export', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let token: string;
  let id: string;
  beforeAll(async () => {
    await startTestDatabase();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = moduleRef.get(PrismaService);
    const result = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        email: 'export@example.com',
        name: 'Export',
        password: 'Password123!',
      })
      .expect(201);
    token = result.body.accessToken;
    id = result.body.user.id;
    const other = await prisma.user.create({
      data: { name: 'Private Other', email: 'other@example.com' },
    });
    const brand = await prisma.brand.create({ data: { name: 'Export Brand' } });
    const product = await prisma.product.create({
      data: {
        gtin: '00614141000418',
        sku: 'EXPORT',
        name: 'Piece',
        brandId: brand.id,
        variants: {
          create: {
            gtin: '00614141000418',
            sku: 'EXPORT',
            size: 'M',
            isPrimary: true,
          },
        },
      },
      include: { variants: true },
    });
    for (const userId of [id, other.id]) {
      const card = await prisma.digitalCard.create({
        data: {
          userId,
          productId: product.id,
          variantId: product.variants[0].id,
        },
      });
      await prisma.shareLink.create({
        data: { cardId: card.id, slug: userId },
      });
      await prisma.ownershipClaim.create({
        data: {
          userId,
          productId: product.id,
          method: 'RECEIPT',
          brandId: brand.id,
          receiptPath: 'receipts/private.jpg',
        },
      });
      await prisma.order.create({
        data: {
          userId,
          subtotal: 123,
          items: { create: { sku: 'EXPORT', quantity: 1, unitPrice: 123 } },
        },
      });
    }
    await prisma.otpChallenge.create({
      data: {
        userId: id,
        phone: '+919999999999',
        purpose: 'LINK_PHONE',
        codeHash: 'private-code-hash',
        expiresAt: new Date(),
      },
    });
  });
  afterAll(async () => {
    await app?.close();
    await stopTestDatabase();
  });
  it('exports only owned data, including variants, without secrets or receipt paths', async () => {
    const result = await request(app.getHttpServer())
      .get('/me/export')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body.profile.id).toBe(id);
    for (const field of [
      'cards',
      'claims',
      'shares',
      'orders',
      'otpChallenges',
    ])
      expect(result.body[field]).toHaveLength(1);
    expect(result.body.cards[0].variant.size).toBe('M');
    const json = JSON.stringify(result.body);
    for (const secret of [
      'password',
      'refreshToken',
      'emailVerificationToken',
      'codeHash',
      'receiptPath',
      'private.jpg',
      'other@example.com',
    ])
      expect(json).not.toContain(secret);
  });
  it('requires authentication', async () => {
    await request(app.getHttpServer()).get('/me/export').expect(401);
  });
  it('rejects tokens belonging to deleted users', async () => {
    await prisma.user.update({
      where: { id },
      data: { deletedAt: new Date(), status: 'INACTIVE' },
    });
    await request(app.getHttpServer())
      .get('/me/export')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
  });
});
