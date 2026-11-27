import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { ClaimMethod, ClaimStatus } from '../generated/prisma';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { startTestDatabase, stopTestDatabase } from './setup-db';

const PASSWORD = 'Password123!';

describe('Public wardrobe (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let token: string;
  let userId: string;
  let teeCard: string;
  let bagCard: string;

  const http = () => request(app.getHttpServer());
  const auth = (req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    await startTestDatabase();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = moduleRef.get(PrismaService);
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await stopTestDatabase();
  });

  beforeEach(async () => {
    await prisma.truncateAll();
    const res = await http()
      .post('/auth/register')
      .send({ email: 'asha@example.com', name: 'Asha Rao', password: PASSWORD })
      .expect(201);
    token = res.body.accessToken;
    userId = res.body.user.id;

    const terra = await prisma.brand.create({
      data: { name: 'Terra', websiteUrl: 'https://terra.example' },
    });
    const loop = await prisma.brand.create({ data: { name: 'Loop' } });
    const tee = await prisma.product.create({
      data: {
        gtin: '00614141000418',
        sku: 'TT-1',
        name: 'Tee',
        brandId: terra.id,
        sustainabilityInfo: {
          create: {
            carbonScoreGrams: 2000,
            recyclabilityPercent: 80,
            verified: true,
          },
        },
      },
    });
    const bag = await prisma.product.create({
      data: {
        gtin: '04006381333931',
        sku: 'LB-1',
        name: 'Bag',
        brandId: loop.id,
      },
    });
    teeCard = (
      await prisma.digitalCard.create({
        data: { userId, productId: tee.id },
      })
    ).id;
    bagCard = (
      await prisma.digitalCard.create({
        data: { userId, productId: bag.id },
      })
    ).id;
  });

  const verify = async (cardId: string) => {
    const card = await prisma.digitalCard.update({
      where: { id: cardId },
      data: { ownershipVerifiedAt: new Date() },
      include: { product: { select: { brandId: true } } },
    });
    await prisma.ownershipClaim.create({
      data: {
        userId,
        productId: card.productId,
        brandId: card.product.brandId,
        method: ClaimMethod.RECEIPT,
        status: ClaimStatus.APPROVED,
      },
    });
  };

  it('refuses to share until a piece is verified', async () => {
    const status = await auth(http().get('/me/wardrobe-share')).expect(200);
    expect(status.body).toEqual({
      canShare: false,
      verifiedPieces: 0,
      visiblePieces: 0,
    });
    await auth(http().post('/me/wardrobe-share')).expect(403);
  });

  it('shares verified, visible pieces with the first name only', async () => {
    await verify(teeCard);
    const share = await auth(http().post('/me/wardrobe-share')).expect(200);
    const slug = share.body.slug as string;

    // Sharing again returns the same live link.
    const again = await auth(http().post('/me/wardrobe-share')).expect(200);
    expect(again.body.slug).toBe(slug);

    const page = await http().get(`/public/wardrobes/${slug}`).expect(200);
    expect(page.headers['cache-control']).toBe('public, max-age=60');
    expect(page.body).toMatchObject({
      slug,
      ownerFirstName: 'Asha',
      totals: { pieces: 1, brands: 1, verifiedFigures: 1 },
    });
    expect(JSON.stringify(page.body)).not.toContain('Rao');
    expect(JSON.stringify(page.body)).not.toContain('asha@example.com');
    expect(page.body.pieces[0]).toMatchObject({
      product: { name: 'Tee' },
      verifiedBy: 'RECEIPT',
      brandUrl: 'https://terra.example',
    });

    // The unverified bag never shows; hiding the tee empties the list.
    await auth(
      http().patch(`/digital-cards/${teeCard}`).send({ showInWardrobe: false }),
    ).expect(200);
    const hidden = await http().get(`/public/wardrobes/${slug}`).expect(200);
    expect(hidden.body.pieces).toEqual([]);

    await verify(bagCard);
    const status = await auth(http().get('/me/wardrobe-share')).expect(200);
    expect(status.body).toMatchObject({
      share: { slug },
      canShare: true,
      verifiedPieces: 2,
      visiblePieces: 1,
    });
  });

  it('gives a new slug after stopping, and the old one is gone', async () => {
    await verify(teeCard);
    const first = await auth(http().post('/me/wardrobe-share')).expect(200);
    await auth(http().delete('/me/wardrobe-share')).expect(204);

    const gone = await http()
      .get(`/public/wardrobes/${first.body.slug}`)
      .expect(404);
    expect(gone.headers['cache-control']).toBe('no-store');

    const second = await auth(http().post('/me/wardrobe-share')).expect(200);
    expect(second.body.slug).not.toBe(first.body.slug);
    await http().get(`/public/wardrobes/${first.body.slug}`).expect(404);
    await http().get(`/public/wardrobes/${second.body.slug}`).expect(200);
  });

  it("only lets the owner change a card's wardrobe setting", async () => {
    const other = await http()
      .post('/auth/register')
      .send({ email: 'b@example.com', name: 'B', password: PASSWORD })
      .expect(201);
    await http()
      .patch(`/digital-cards/${teeCard}`)
      .set('Authorization', `Bearer ${other.body.accessToken}`)
      .send({ showInWardrobe: false })
      .expect(404);
    await auth(
      http().patch(`/digital-cards/${teeCard}`).send({ showInWardrobe: 'no' }),
    ).expect(400);
  });

  it('adds brandUrl to public tags and lists share channels', async () => {
    await verify(teeCard);
    const link = await auth(
      http().post(`/digital-cards/${teeCard}/share`),
    ).expect(200);
    const tag = await http().get(`/public/tags/${link.body.slug}`).expect(200);
    expect(tag.body.brandUrl).toBe('https://terra.example');

    const channels = await http().get('/public/share-channels').expect(200);
    expect(channels.body.map((c: { id: string }) => c.id)).toEqual(
      expect.arrayContaining(['whatsapp', 'instagram', 'qr', 'copy']),
    );
  });
});
