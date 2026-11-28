import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types';
import { BrandStatus, Role } from '../generated/prisma';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { startTestDatabase, stopTestDatabase } from './setup-db';

const PASSWORD = 'Password123!';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]);
const PDF = Buffer.from('%PDF-1.7\ncertificate');

describe('Brand portal (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let uploads: string;
  let shopper: { token: string; id: string };
  let owner: string;
  let rival: string;
  let admin: string;
  let terraId: string;
  let loopId: string;
  let productId: string;
  let cardId: string;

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
  const register = async (email: string, name = 'Test User') => {
    const res = await http()
      .post('/auth/register')
      .send({ email, name, password: PASSWORD })
      .expect(201);
    return { token: res.body.accessToken as string, id: res.body.user.id };
  };
  const uploadReceipt = () =>
    as(shopper.token)
      .post(`/digital-cards/${cardId}/ownership/receipt`)
      .attach('file', JPEG, 'receipt.jpg')
      .expect(200);
  const pendingClaim = async () =>
    (
      await prisma.ownershipClaim.findFirstOrThrow({
        where: { status: 'PENDING' },
      })
    ).id;
  const claims = (brandId = terraId) => `/brand/${brandId}/claims`;

  beforeAll(async () => {
    uploads = await mkdtemp(join(tmpdir(), 'staka-e2e-portal-'));
    process.env.UPLOADS_DIR = uploads;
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
    await rm(uploads, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await prisma.truncateAll();
    shopper = await register('shopper@example.com', 'Asha Rao');
    const ownerUser = await register('owner@terra.example');
    const rivalUser = await register('owner@loop.example');
    const adminUser = await register('admin@staka.example');
    await prisma.user.update({
      where: { id: adminUser.id },
      data: { role: Role.ADMIN },
    });
    owner = ownerUser.token;
    rival = rivalUser.token;
    admin = adminUser.token;

    terraId = (
      await prisma.brand.create({ data: { name: 'Terra', status: 'ACTIVE' } })
    ).id;
    loopId = (
      await prisma.brand.create({ data: { name: 'Loop', status: 'ACTIVE' } })
    ).id;
    await prisma.brandMember.createMany({
      data: [
        { brandId: terraId, userId: ownerUser.id, role: 'OWNER' },
        { brandId: loopId, userId: rivalUser.id, role: 'OWNER' },
      ],
    });

    const product = await as(owner)
      .post(`/brand/${terraId}/products`)
      .send({
        name: 'Organic Tee',
        variants: [
          { gtin: '0614141000418', sku: 'TT-S', size: 'S' },
          { gtin: '4006381333931', sku: 'TT-M', size: 'M' },
        ],
      })
      .expect(201);
    productId = product.body.id;

    const card = await as(shopper.token)
      .post('/digital-cards')
      .send({ gtin: '4006381333931' })
      .expect(201);
    cardId = card.body.id;
  });

  describe('access', () => {
    it("lists the user's brands on /auth/me", async () => {
      const me = await as(owner).get('/auth/me').expect(200);
      expect(me.body.brands).toEqual([
        expect.objectContaining({
          id: terraId,
          name: 'Terra',
          role: 'OWNER',
          status: 'ACTIVE',
        }),
      ]);
    });

    it("answers 404 for another brand's URLs", async () => {
      await as(rival).get(`/brand/${terraId}/products`).expect(404);
      await as(rival).get(claims()).expect(404);
      await as(rival)
        .get(`/brand/${terraId}/products/${productId}`)
        .expect(404);
      // The product is not reachable through the rival's own brand either.
      await as(rival).get(`/brand/${loopId}/products/${productId}`).expect(404);
      await as(admin).get(claims()).expect(404);
      await as(owner).get('/brand/not-a-uuid/claims').expect(404);
    });

    it('closes the portal to a suspended or pending brand', async () => {
      await prisma.brand.update({
        where: { id: terraId },
        data: { status: BrandStatus.SUSPENDED },
      });
      await as(owner).get(`/brand/${terraId}/products`).expect(403);
      await as(owner)
        .patch(`/brand/${terraId}/products/${productId}`)
        .send({ name: 'New name' })
        .expect(403);

      await prisma.brand.update({
        where: { id: terraId },
        data: { status: BrandStatus.PENDING },
      });
      await as(owner).get(`/brand/${terraId}/products`).expect(403);
    });
  });

  describe('claims', () => {
    it('lets the brand approve; the shopper sees who decided', async () => {
      await uploadReceipt();
      const status = await as(shopper.token)
        .get(`/digital-cards/${cardId}/ownership`)
        .expect(200);
      expect(status.body).toMatchObject({
        status: 'PENDING',
        brandName: 'Terra',
      });

      const queue = await as(owner).get(claims()).expect(200);
      expect(queue.body.items).toHaveLength(1);
      expect(queue.body.items[0]).toMatchObject({
        status: 'PENDING',
        brandId: terraId,
        user: { name: 'Asha Rao' },
        product: { size: 'M' },
      });
      expect(queue.body.items[0].user.email).toBeUndefined();

      const claimId = queue.body.items[0].id as string;
      await as(owner)
        .get(`${claims()}/${claimId}/receipt`)
        .expect(200)
        .expect('Content-Type', 'image/jpeg');
      await as(rival)
        .get(`${claims(loopId)}/${claimId}`)
        .expect(404);
      await as(rival)
        .post(`${claims(loopId)}/${claimId}/approve`)
        .expect(404);

      const approved = await as(owner)
        .post(`${claims()}/${claimId}/approve`)
        .expect(200);
      expect(approved.body).toMatchObject({
        status: 'APPROVED',
        decidedBy: 'BRAND',
      });
      await as(owner).post(`${claims()}/${claimId}/approve`).expect(409);

      const card = await as(shopper.token)
        .get(`/digital-cards/${cardId}`)
        .expect(200);
      expect(card.body.ownership).toMatchObject({
        status: 'VERIFIED',
        decidedBy: 'BRAND',
        brandName: 'Terra',
      });
    });

    it('rejects with a reason; the shopper disputes once; STAKA overturns', async () => {
      await uploadReceipt();
      const claimId = await pendingClaim();

      await as(owner)
        .post(`${claims()}/${claimId}/reject`)
        .send({ reason: 'no' })
        .expect(400);
      await as(owner)
        .post(`${claims()}/${claimId}/reject`)
        .send({ reason: 'The receipt is for a different shop' })
        .expect(200);

      const before = await as(shopper.token)
        .get(`/digital-cards/${cardId}/ownership`)
        .expect(200);
      expect(before.body).toMatchObject({
        status: 'REJECTED',
        decidedBy: 'BRAND',
        canDispute: true,
        lastRejectionReason: 'The receipt is for a different shop',
      });

      const dispute = (message: string) =>
        as(shopper.token)
          .post(`/digital-cards/${cardId}/ownership/dispute`)
          .send({ message });
      await dispute('too short').expect(400);
      const disputed = await dispute(
        'It is the same shop; it changed its name last year.',
      ).expect(200);
      expect(disputed.body).toMatchObject({
        canDispute: false,
        dispute: { status: 'OPEN' },
      });
      await dispute('Asking a second time, please look.').expect(409);

      const open = await as(admin).get('/admin/disputes').expect(200);
      expect(open.body.items).toHaveLength(1);
      const disputeId = open.body.items[0].id as string;
      expect(open.body.items[0].claim).toMatchObject({
        rejectionReason: 'The receipt is for a different shop',
      });
      await as(owner).get('/admin/disputes').expect(403);

      const resolved = await as(admin)
        .post(`/admin/disputes/${disputeId}/resolve`)
        .send({ outcome: 'OVERTURN', note: 'Same shop, new name.' })
        .expect(200);
      expect(resolved.body).toMatchObject({
        status: 'OVERTURNED',
        claim: { status: 'APPROVED', decidedBy: 'ADMIN' },
      });
      await as(admin)
        .post(`/admin/disputes/${disputeId}/resolve`)
        .send({ outcome: 'UPHOLD', note: 'Changed my mind' })
        .expect(409);

      const after = await as(shopper.token)
        .get(`/digital-cards/${cardId}/ownership`)
        .expect(200);
      expect(after.body).toMatchObject({
        status: 'VERIFIED',
        dispute: {
          status: 'OVERTURNED',
          resolutionNote: 'Same shop, new name.',
        },
      });
    });

    it('upholds a rejection without verifying', async () => {
      await uploadReceipt();
      const claimId = await pendingClaim();
      await as(owner)
        .post(`${claims()}/${claimId}/reject`)
        .send({ reason: 'Blurry photo' })
        .expect(200);
      await as(shopper.token)
        .post(`/digital-cards/${cardId}/ownership/dispute`)
        .send({ message: 'You can read the total if you zoom in.' })
        .expect(200);
      const { id } = await prisma.claimDispute.findFirstOrThrow();

      await as(admin)
        .post(`/admin/disputes/${id}/resolve`)
        .send({ outcome: 'UPHOLD', note: 'The product line is unreadable.' })
        .expect(200);
      const status = await as(shopper.token)
        .get(`/digital-cards/${cardId}/ownership`)
        .expect(200);
      expect(status.body).toMatchObject({
        status: 'REJECTED',
        dispute: { status: 'UPHELD' },
        canDispute: false,
      });
    });

    it('lets STAKA override any claim; claims stay pending without a team', async () => {
      // Terra has no team now: its claims wait (for STAKA or a future team).
      await prisma.brandMember.deleteMany({ where: { brandId: terraId } });
      await uploadReceipt();
      const claimId = await pendingClaim();

      // /claims is read-only for admins now.
      await as(admin).get('/claims').expect(200);
      await as(admin).post(`/claims/${claimId}/approve`).expect(403);
      await as(admin).post(`/claims/${claimId}/reject`).expect(403);

      const approved = await as(admin)
        .post(`/admin/claims/${claimId}/override`)
        .send({ decision: 'APPROVE', reason: 'Checked with the shop' })
        .expect(200);
      expect(approved.body).toMatchObject({
        status: 'APPROVED',
        decidedBy: 'ADMIN',
      });
      await as(admin)
        .post(`/admin/claims/${claimId}/override`)
        .send({ decision: 'APPROVE', reason: 'Again' })
        .expect(409);

      // Share, then overrule the approval: the piece and its link go away.
      const link = await as(shopper.token)
        .post(`/digital-cards/${cardId}/share`)
        .expect(200);
      await http().get(`/public/tags/${link.body.slug}`).expect(200);
      await as(admin)
        .post(`/admin/claims/${claimId}/override`)
        .send({ decision: 'REJECT', reason: 'The receipt was edited' })
        .expect(200);
      await http().get(`/public/tags/${link.body.slug}`).expect(404);
      const card = await as(shopper.token)
        .get(`/digital-cards/${cardId}`)
        .expect(200);
      expect(card.body.ownership).toMatchObject({
        status: 'REJECTED',
        decidedBy: 'ADMIN',
        canDispute: false,
      });
    });
  });

  describe('catalog extras', () => {
    it('lets an admin hide a product from scans and search, and unhide it', async () => {
      await as(admin)
        .post(`/admin/products/${productId}/hide`)
        .send({ reason: 'Misleading claims' })
        .expect(200);

      await as(shopper.token).get('/products/gtin/0614141000418').expect(404);
      const search = await as(shopper.token)
        .get('/products?search=organic')
        .expect(200);
      expect(search.body.total).toBe(0);
      await as(shopper.token)
        .post('/digital-cards')
        .send({ gtin: '0614141000418' })
        .expect(404);
      // Admins and the brand still see it, flagged.
      const forAdmin = await as(admin)
        .get('/products/gtin/0614141000418')
        .expect(200);
      expect(forAdmin.body.hidden).toBe(true);
      const forBrand = await as(owner)
        .get(`/brand/${terraId}/products/${productId}`)
        .expect(200);
      expect(forBrand.body.hidden).toBe(true);

      await as(admin).post(`/admin/products/${productId}/unhide`).expect(200);
      await as(shopper.token).get('/products/gtin/0614141000418').expect(200);
      await as(owner).post(`/admin/products/${productId}/hide`).expect(403);
    });

    it('stores a certificate for verified figures behind signed links', async () => {
      const base = `/brand/${terraId}/products/${productId}`;
      await as(owner)
        .post(`${base}/certificate`)
        .attach('file', PDF, 'cert.pdf')
        .expect(409);

      await as(owner)
        .patch(base)
        .send({
          sustainabilityInfo: {
            carbonScoreGrams: 1200,
            recyclabilityPercent: 70,
            verified: true,
            certifierName: 'GOTS',
          },
        })
        .expect(200);
      await as(owner)
        .post(`${base}/certificate`)
        .attach('file', Buffer.from('<html>'), 'cert.pdf')
        .expect(400);
      await as(owner)
        .post(`${base}/certificate`)
        .attach('file', PDF, 'cert.pdf')
        .expect(204);

      const product = await as(shopper.token)
        .get(`/products/${productId}`)
        .expect(200);
      expect(product.body.sustainabilityInfo.hasCertificate).toBe(true);

      for (const url of [
        `${base}/certificate`,
        `/admin/products/${productId}/certificate`,
      ]) {
        const token = url.startsWith('/admin') ? admin : owner;
        const link = await as(token).get(url).expect(200);
        const path = new URL(link.body.url as string).pathname;
        const file = await http().get(path).expect(200);
        expect(file.headers['content-type']).toBe('application/pdf');
      }
    });

    it("adds and removes other shops' codes, refusing ones in use", async () => {
      const product = await as(owner)
        .get(`/brand/${terraId}/products/${productId}`)
        .expect(200);
      const variantId = product.body.variants[1].id as string;
      const aliases = `/brand/${terraId}/products/${productId}/variants/${variantId}/aliases`;

      const alias = await as(owner)
        .post(aliases)
        .send({ code: 'MYN-1', source: 'Myntra' })
        .expect(201);
      expect(alias.body).toMatchObject({ code: 'MYN-1', source: 'Myntra' });
      const clash = await as(owner)
        .post(aliases)
        .send({ code: 'tt-s' })
        .expect(409);
      expect(clash.body).toMatchObject({ field: 'code', code: 'tt-s' });

      await as(owner).delete(`${aliases}/${alias.body.id}`).expect(204);
      await as(owner).delete(`${aliases}/${alias.body.id}`).expect(404);
    });
  });
});
