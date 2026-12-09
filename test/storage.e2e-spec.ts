import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types';
import { Role } from '../generated/prisma';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { startTestDatabase, stopTestDatabase } from './setup-db';

const PASSWORD = 'Password123!';
const PDF = Buffer.from('%PDF-1.7\nreceipt');

describe('Private file storage (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let uploads: string;
  let shopper: string;
  let stranger: string;
  let admin: string;
  let claimId: string;

  const http = () => request(app.getHttpServer());
  const register = async (email: string) => {
    const res = await http()
      .post('/auth/register')
      .send({ email, name: 'Test', password: PASSWORD })
      .expect(201);
    return res.body as { accessToken: string; user: { id: string } };
  };

  beforeAll(async () => {
    uploads = await mkdtemp(join(tmpdir(), 'staka-e2e-storage-'));
    process.env.UPLOADS_DIR = uploads;
    process.env.STORAGE_DRIVER = 'local';
    process.env.API_PUBLIC_URL = 'http://api.test';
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
    shopper = (await register('shopper@example.com')).accessToken;
    stranger = (await register('stranger@example.com')).accessToken;
    const adminUser = await register('admin@example.com');
    await prisma.user.update({
      where: { id: adminUser.user.id },
      data: { role: Role.ADMIN },
    });
    admin = adminUser.accessToken;

    const brand = await prisma.brand.create({ data: { name: 'Terra' } });
    await prisma.product.create({
      data: {
        gtin: '00614141000418',
        sku: 'TT-1',
        name: 'Tee',
        brandId: brand.id,
      },
    });
    const card = await http()
      .post('/digital-cards')
      .set('Authorization', `Bearer ${shopper}`)
      .send({ gtin: '0614141000418' })
      .expect(201);
    await http()
      .post(`/digital-cards/${card.body.id}/ownership/receipt`)
      .set('Authorization', `Bearer ${shopper}`)
      .attach('file', PDF, 'receipt.pdf')
      .expect(200);
    claimId = (await prisma.ownershipClaim.findFirstOrThrow()).id;
  });

  it('gives the uploader and admins a signed link that serves the file', async () => {
    for (const token of [shopper, admin]) {
      const link = await http()
        .get(`/claims/${claimId}/receipt/link`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(link.body.url).toMatch(/^http:\/\/api\.test\/files\/.+/);

      const path = (link.body.url as string).replace('http://api.test', '');
      const file = await http().get(path).expect(200);
      expect(file.headers['content-type']).toBe('application/pdf');
      expect(file.headers['cache-control']).toBe('private, no-store');
      expect(file.headers['content-security-policy']).toContain('sandbox');
      expect(Buffer.from(file.body as Buffer)).toEqual(PDF);
    }
  });

  it("hides another shopper's receipt link behind a 404", async () => {
    await http()
      .get(`/claims/${claimId}/receipt/link`)
      .set('Authorization', `Bearer ${stranger}`)
      .expect(404);
  });

  it('rejects a tampered or made-up file token', async () => {
    const link = await http()
      .get(`/claims/${claimId}/receipt/link`)
      .set('Authorization', `Bearer ${shopper}`)
      .expect(200);
    const token = link.body.url.split('/files/')[1] as string;
    await http()
      .get(`/files/${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`)
      .expect(404);
    await http().get('/files/nonsense').expect(404);
  });
});
