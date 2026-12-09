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
import { AnalysisQueue } from '../src/receipt-analysis/analysis-queue';
import {
  OCR_PROVIDER,
  OcrUnavailableError,
  type OcrProvider,
} from '../src/receipt-analysis/ocr-provider';
import { startTestDatabase, stopTestDatabase } from './setup-db';

const PASSWORD = 'Password123!';
const jpeg = (marker: number) =>
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, marker]);
const GOOD = jpeg(1);
const BLURRY = jpeg(2);
const BROKEN = jpeg(3);

const GOOD_TEXT = `TERRA THREADS
Date: 05/11/2026
Organic Tee M   TT-M   1,299.00
Grand Total   1,299.00`;

/** Reads a canned text per test file, so no OCR install is needed. */
class FakeOcr implements OcrProvider {
  readonly name = 'fake';
  extract(file: Buffer) {
    if (file.equals(BROKEN)) {
      return Promise.reject(
        new OcrUnavailableError('tesseract is not installed'),
      );
    }
    const text = file.equals(GOOD) ? GOOD_TEXT : '~ ~';
    return Promise.resolve({ text, source: 'ocr' as const });
  }
}

describe('Receipt analysis (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let queue: AnalysisQueue;
  let uploads: string;
  let owner: string;
  let admin: string;
  let brandId: string;

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({
    get: (url: string) =>
      http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string) =>
      http().post(url).set('Authorization', `Bearer ${token}`),
  });
  const register = async (email: string) => {
    const res = await http()
      .post('/auth/register')
      .send({ email, name: 'Test', password: PASSWORD })
      .expect(201);
    return { token: res.body.accessToken as string, id: res.body.user.id };
  };
  /** A new shopper scans the tee and uploads `file`; returns the claim id. */
  const shopperUploads = async (email: string, file: Buffer) => {
    const shopper = await register(email);
    const card = await auth(shopper.token)
      .post('/digital-cards')
      .send({ gtin: '0614141000418' })
      .expect(201);
    await auth(shopper.token)
      .post(`/digital-cards/${card.body.id}/ownership/receipt`)
      .attach('file', file, 'receipt.jpg')
      .expect(200);
    await queue.drain();
    const claim = await prisma.ownershipClaim.findFirstOrThrow({
      where: { userId: shopper.id },
    });
    return claim.id;
  };

  beforeAll(async () => {
    uploads = await mkdtemp(join(tmpdir(), 'staka-e2e-ocr-'));
    process.env.UPLOADS_DIR = uploads;
    await startTestDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OCR_PROVIDER)
      .useValue(new FakeOcr())
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = moduleRef.get(PrismaService);
    queue = moduleRef.get(AnalysisQueue);
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await stopTestDatabase();
    await rm(uploads, { recursive: true, force: true });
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
    brandId = (
      await prisma.brand.create({
        data: { name: 'Terra Threads', status: 'ACTIVE' },
      })
    ).id;
    await prisma.brandMember.create({
      data: { brandId, userId: ownerUser.id, role: 'OWNER' },
    });
    await auth(owner)
      .post(`/brand/${brandId}/products`)
      .send({
        name: 'Organic Tee',
        variants: [{ gtin: '0614141000418', sku: 'TT-M', size: 'M' }],
      })
      .expect(201);
  });

  it('reads a receipt in the background and scores it', async () => {
    const claimId = await shopperUploads('a@example.com', GOOD);

    const detail = await auth(owner)
      .get(`/brand/${brandId}/claims/${claimId}`)
      .expect(200);
    expect(detail.body).toMatchObject({ score: 100, isDuplicate: false });
    expect(detail.body.analysis).toMatchObject({
      status: 'DONE',
      shopName: 'TERRA THREADS',
      totalMinor: 129900,
      brandMatch: true,
      productMatch: true,
      dateOk: true,
    });
  });

  it('flags a receipt another shopper already used, without naming the claim to the brand', async () => {
    const first = await shopperUploads('a@example.com', GOOD);
    const second = await shopperUploads('b@example.com', GOOD);

    const forBrand = await auth(owner)
      .get(`/brand/${brandId}/claims/${second}`)
      .expect(200);
    expect(forBrand.body.analysis.isDuplicate).toBe(true);
    expect(forBrand.body.analysis.duplicateOfClaimId).toBeUndefined();
    expect(forBrand.body.score).toBeLessThanOrEqual(10);

    const forAdmin = await auth(admin).get(`/claims/${second}`).expect(200);
    expect(forAdmin.body.analysis.duplicateOfClaimId).toBe(first);

    const list = await auth(owner)
      .get(`/brand/${brandId}/claims?sort=score`)
      .expect(200);
    expect(list.body.items.map((c: { id: string }) => c.id)).toEqual([
      first,
      second,
    ]);
  });

  it('marks unreadable and failed checks, and lets STAKA re-run one', async () => {
    const blurry = await shopperUploads('a@example.com', BLURRY);
    const broken = await shopperUploads('b@example.com', BROKEN);

    const unreadable = await auth(owner)
      .get(`/brand/${brandId}/claims/${blurry}`)
      .expect(200);
    expect(unreadable.body.analysis).toMatchObject({
      status: 'UNREADABLE',
      score: 0,
    });

    const failed = await auth(owner)
      .get(`/brand/${brandId}/claims/${broken}`)
      .expect(200);
    expect(failed.body.analysis).toMatchObject({
      status: 'FAILED',
      error: 'tesseract is not installed',
    });

    await auth(owner)
      .post(`/admin/claims/${broken}/analysis/rerun`)
      .expect(403);
    await auth(admin)
      .post(`/admin/claims/${broken}/analysis/rerun`)
      .expect(202);
    await queue.drain();
    const again = await prisma.receiptAnalysis.findUniqueOrThrow({
      where: { claimId: broken },
    });
    expect(again).toMatchObject({ status: 'FAILED', attempts: 2 });
  });
});
