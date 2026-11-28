import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { OrderStatus, Role } from '../generated/prisma';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { startTestDatabase, stopTestDatabase } from './setup-db';

const PASSWORD = 'Password123!';
// Valid EAN-13s (stored with a leading zero).
const TEE_S = '0614141000418';
const TEE_M = '4006381333931';
const TEE_L = '0012345678905';

describe('Product variants (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: string;
  let shopper: { token: string; id: string };
  let brandId: string;

  const http = () => request(app.getHttpServer());
  const register = async (email: string) => {
    const res = await http()
      .post('/auth/register')
      .send({ email, name: email.split('@')[0], password: PASSWORD })
      .expect(201);
    return {
      token: res.body.accessToken as string,
      id: res.body.user.id as string,
    };
  };
  const createTee = () =>
    http()
      .post(`/brand/${brandId}/products`)
      .set('Authorization', `Bearer ${admin}`)
      .send({
        name: 'Organic Tee',
        category: 'TOPS',
        styleCode: 'TT-TEE',
        variants: [
          { gtin: TEE_S, sku: 'TT-TEE-S', size: 'S', colour: 'Green' },
          {
            gtin: TEE_M,
            sku: 'TT-TEE-M',
            size: 'M',
            colour: 'Green',
            aliases: ['MYN-555'],
          },
        ],
      });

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
    const adminUser = await register('admin@example.com');
    await prisma.user.update({
      where: { id: adminUser.id },
      data: { role: Role.ADMIN },
    });
    admin = adminUser.token;
    shopper = await register('shopper@example.com');
    brandId = (
      await prisma.brand.create({ data: { name: 'Terra', status: 'ACTIVE' } })
    ).id;
    // The admin account doubles as the brand's owner: brands edit the catalog.
    await prisma.brandMember.create({
      data: { brandId, userId: adminUser.id, role: 'OWNER' },
    });
  });

  it('creates a style with variants; the first is primary', async () => {
    const res = await createTee().expect(201);

    expect(res.body).toMatchObject({
      gtin: '00614141000418',
      sku: 'TT-TEE-S',
      category: 'TOPS',
      styleCode: 'TT-TEE',
    });
    expect(res.body.variants).toHaveLength(2);
    expect(res.body.variants[0]).toMatchObject({ isPrimary: true, size: 'S' });
    expect(res.body.variants[1].aliases).toEqual([
      expect.objectContaining({ code: 'MYN-555' }),
    ]);
  });

  it('still accepts the v1 gtin + sku shortcut', async () => {
    const res = await http()
      .post(`/brand/${brandId}/products`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ name: 'Tote', gtin: TEE_L, sku: 'TOTE-1' })
      .expect(201);
    expect(res.body.variants).toEqual([
      expect.objectContaining({ gtin: '00012345678905', isPrimary: true }),
    ]);
  });

  it('returns 409 naming the code that another product uses', async () => {
    await createTee().expect(201);

    const res = await http()
      .post(`/brand/${brandId}/products`)
      .set('Authorization', `Bearer ${admin}`)
      .send({
        name: 'Other',
        variants: [
          { gtin: TEE_L, sku: 'NEW-1' },
          { gtin: TEE_L.replace(/^0/, ''), sku: 'NEW-2' },
        ],
      })
      .expect(400);
    expect(res.body.message).toContain('variants.1.gtin');

    const clash = await http()
      .post(`/brand/${brandId}/products`)
      .set('Authorization', `Bearer ${admin}`)
      .send({
        name: 'Other',
        variants: [
          { gtin: TEE_L, sku: 'NEW-1' },
          { gtin: '9780306406157', sku: 'myn-555' },
        ],
      })
      .expect(409);
    expect(clash.body).toMatchObject({
      field: 'variants.1.sku',
      code: 'myn-555',
      message: expect.stringContaining('Organic Tee'),
    });
  });

  it('finds the product from a non-primary GTIN and says which variant', async () => {
    await createTee().expect(201);

    const res = await http()
      .get(`/products/gtin/${TEE_M}`)
      .set('Authorization', `Bearer ${shopper.token}`)
      .expect(200);
    expect(res.body.matchedVariant).toMatchObject({
      size: 'M',
      sku: 'TT-TEE-M',
    });
    expect(res.body.variants).toHaveLength(2);

    const bySku = await http()
      .get('/products/sku/myn-555')
      .set('Authorization', `Bearer ${shopper.token}`)
      .expect(200);
    expect(bySku.body.matchedVariant.sku).toBe('TT-TEE-M');
  });

  it('stores the scanned variant on the card and matches an order by shop code', async () => {
    await createTee().expect(201);

    const card = await http()
      .post('/digital-cards')
      .set('Authorization', `Bearer ${shopper.token}`)
      .send({ gtin: TEE_M })
      .expect(201);
    expect(card.body.variant).toMatchObject({ size: 'M' });

    // Same style, another size: the same card comes back.
    const again = await http()
      .post('/digital-cards')
      .set('Authorization', `Bearer ${shopper.token}`)
      .send({ gtin: TEE_S })
      .expect(200);
    expect(again.body.id).toBe(card.body.id);

    await prisma.order.create({
      data: {
        userId: shopper.id,
        subtotal: 1000,
        status: OrderStatus.PAID,
        items: { create: [{ sku: 'MYN-555', quantity: 1, unitPrice: 1000 }] },
      },
    });
    const owned = await http()
      .post(`/digital-cards/${card.body.id}/ownership/order-match`)
      .set('Authorization', `Bearer ${shopper.token}`)
      .expect(200);
    expect(owned.body.status).toBe('VERIFIED');
  });

  it('replaces the variant list on update and protects scanned variants', async () => {
    const created = await createTee().expect(201);
    const [small, medium] = created.body.variants;

    // Make M the primary, drop S, add L.
    const updated = await http()
      .patch(`/brand/${brandId}/products/${created.body.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({
        variants: [
          { id: medium.id, gtin: TEE_M, sku: 'TT-TEE-M', size: 'M' },
          { gtin: TEE_L, sku: 'TT-TEE-L', size: 'L' },
        ],
      })
      .expect(200);
    expect(updated.body).toMatchObject({ gtin: '04006381333931' });
    expect(updated.body.variants.map((v: { size: string }) => v.size)).toEqual([
      'M',
      'L',
    ]);
    expect(await prisma.productVariant.count({ where: { id: small.id } })).toBe(
      0,
    );

    await http()
      .post('/digital-cards')
      .set('Authorization', `Bearer ${shopper.token}`)
      .send({ gtin: TEE_L })
      .expect(201);
    const blocked = await http()
      .patch(`/brand/${brandId}/products/${created.body.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ variants: [{ id: medium.id, gtin: TEE_M, sku: 'TT-TEE-M' }] })
      .expect(409);
    expect(blocked.body.message).toContain('scanned');
  });

  it('imports a CSV grouped by style code and updates it on re-upload', async () => {
    const header =
      'gtin,sku,name,brandName,style_code,size,colour,category,description,imageUrl,carbonScoreGrams,recyclabilityPercent,verified,certifierName';
    const file = [
      header,
      `${TEE_S},TT-TEE-S,Organic Tee,Terra,TT-TEE,S,Green,TOPS,,,2100,80,true,GOTS`,
      `${TEE_M},TT-TEE-M,Organic Tee,Terra,TT-TEE,M,Green,TOPS,,,,,,`,
    ].join('\n');

    const report = await http()
      .post(`/brand/${brandId}/products/import`)
      .set('Authorization', `Bearer ${admin}`)
      .attach('file', Buffer.from(file), 'catalog.csv')
      .expect(200);
    expect(report.body).toMatchObject({
      created: 1,
      variantsCreated: 2,
      failed: 0,
    });

    const product = await prisma.product.findUniqueOrThrow({
      where: { styleCode: 'TT-TEE' },
      include: { variants: true, sustainabilityInfo: true },
    });
    expect(product.gtin).toBe('00614141000418');
    expect(product.variants).toHaveLength(2);
    expect(product.sustainabilityInfo?.certifierName).toBe('GOTS');

    const second = await http()
      .post(`/brand/${brandId}/products/import`)
      .set('Authorization', `Bearer ${admin}`)
      .attach(
        'file',
        Buffer.from(
          `${header}\n${TEE_L},TT-TEE-L,Organic Tee,Terra,TT-TEE,L,Green,TOPS,,,,,,`,
        ),
        'catalog.csv',
      )
      .expect(200);
    expect(second.body).toMatchObject({
      created: 0,
      updated: 1,
      variantsCreated: 1,
    });
    expect(
      await prisma.productVariant.count({ where: { productId: product.id } }),
    ).toBe(3);
  });
});
