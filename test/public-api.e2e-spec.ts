import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { startTestDatabase, stopTestDatabase } from './setup-db';

describe('Public endpoints (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let slug: string;

  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    process.env.CORS_ORIGINS = 'https://staka.example';
    await startTestDatabase();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = moduleRef.get(PrismaService);

    await prisma.truncateAll();
    const user = await prisma.user.create({
      data: { email: 'a@example.com', name: 'Asha Rao', password: 'x' },
    });
    const brand = await prisma.brand.create({ data: { name: 'Terra' } });
    const product = await prisma.product.create({
      data: {
        gtin: '00614141000418',
        sku: 'TT-1',
        name: 'Tee',
        brandId: brand.id,
      },
    });
    const card = await prisma.digitalCard.create({
      data: {
        userId: user.id,
        productId: product.id,
        ownershipVerifiedAt: new Date(),
      },
    });
    slug = (
      await prisma.shareLink.create({ data: { cardId: card.id, slug: 'pub1' } })
    ).slug;
  }, 180_000);

  afterAll(async () => {
    delete process.env.CORS_ORIGINS;
    await app.close();
    await stopTestDatabase();
  });

  it('serves a shared tag to any origin without caching revocable personal data', async () => {
    const res = await http()
      .get(`/public/tags/${slug}`)
      .set('Origin', 'https://someone-elses-blog.example')
      .expect(200);

    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-ratelimit-limit']).toBe('60');
    expect(res.body.ownerFirstName).toBe('Asha');
  });

  it('answers a CORS preflight for public routes from any origin', async () => {
    const res = await http()
      .options(`/public/tags/${slug}`)
      .set('Origin', 'https://anywhere.example')
      .set('Access-Control-Request-Method', 'GET')
      .expect(204);
    expect(res.headers['access-control-allow-origin']).toBe('*');
  });

  it('keeps private routes to the configured origins', async () => {
    const res = await http()
      .get('/digital-cards/mine')
      .set('Origin', 'https://someone-elses-blog.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('never caches a missing tag', async () => {
    const res = await http().get('/public/tags/nope').expect(404);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('limits each IP to 60 requests a minute with Retry-After', async () => {
    let last: request.Response | undefined;
    for (let i = 0; i < 61; i++) {
      last = await http().get(`/public/tags/${slug}-${i}`);
    }
    // The earlier tests used some of this minute's budget as well.
    expect(last!.status).toBe(429);
    expect(Number(last!.headers['retry-after'])).toBeGreaterThan(0);
    expect(last!.body.message).toMatch(/Try again in \d+ seconds/);
  });
});
