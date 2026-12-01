import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { EventsService } from '../src/events/events.service';
import { startTestDatabase, stopTestDatabase } from './setup-db';
describe('Events privacy and analytics', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let events: EventsService;
  beforeAll(async () => {
    await startTestDatabase();
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = module.get(PrismaService);
    events = module.get(EventsService);
  });
  afterAll(async () => {
    await app?.close();
    await stopTestDatabase();
  });
  it('deduplicates public views, excludes owner views and scopes analytics', async () => {
    const register = async (email: string) =>
      (
        await request(app.getHttpServer())
          .post('/auth/register')
          .send({ email, name: 'Viewer', password: 'Password123!' })
          .expect(201)
      ).body as { accessToken: string; user: { id: string } };
    const owner = await register('owner@example.com');
    const other = await register('other@example.com');
    const brand = await prisma.brand.create({
      data: {
        name: 'Analytics',
        status: 'ACTIVE',
        members: { create: { userId: owner.user.id, role: 'OWNER' } },
      },
    });
    const product = await prisma.product.create({
      data: {
        brandId: brand.id,
        name: 'Piece',
        gtin: '00614141000418',
        sku: 'EVENT',
      },
    });
    const card = await prisma.digitalCard.create({
      data: {
        productId: product.id,
        userId: owner.user.id,
        ownershipVerifiedAt: new Date(),
        shareLink: { create: { slug: 'event-tag' } },
      },
    });
    await request(app.getHttpServer())
      .post('/public/events')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ slug: 'event-tag' })
      .expect(201, { accepted: false });
    await Promise.all(
      [1, 2].map(() =>
        request(app.getHttpServer())
          .post('/public/events')
          .send({ slug: 'event-tag' })
          .expect(201),
      ),
    );
    expect(await prisma.event.count({ where: { type: 'VIEW' } })).toBe(1);
    const stored = await prisma.event.findFirstOrThrow();
    expect(stored.visitorHash).toMatch(/^[a-f0-9]{64}$/);
    await request(app.getHttpServer())
      .post('/events')
      .set('Authorization', `Bearer ${other.accessToken}`)
      .send({ cardId: card.id, type: 'SHARED', channel: 'whatsapp' })
      .expect(404);
    await request(app.getHttpServer())
      .get(`/brand/${brand.id}/analytics/funnel`)
      .set('Authorization', `Bearer ${other.accessToken}`)
      .expect(404);
    const top = await request(app.getHttpServer())
      .get(`/brand/${brand.id}/analytics/top-products`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(top.body[0].productId).toBe(product.id);
    await prisma.event.updateMany({
      data: { createdAt: new Date(Date.now() - 86400000) },
    });
    await events.rollup();
    await events.rollup();
    expect(await prisma.eventDaily.count()).toBe(1);
    const exported = await request(app.getHttpServer())
      .get('/me/export')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(exported.body.events).toHaveLength(1);
    expect(JSON.stringify(exported.body.events)).not.toContain('visitorHash');
    await request(app.getHttpServer())
      .delete('/me')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ password: 'Password123!' })
      .expect(200);
    expect(await prisma.event.count()).toBe(0);
  });
});
