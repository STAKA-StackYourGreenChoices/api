import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { StorageService } from '../src/storage/storage.service';
import { startTestDatabase, stopTestDatabase } from './setup-db';
describe('Brand onboarding', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  beforeAll(async () => {
    await startTestDatabase();
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(StorageService)
      .useValue({
        put: jest.fn(),
        delete: jest.fn(),
        signedLink: jest
          .fn()
          .mockResolvedValue({ url: 'https://example.com/private' }),
      })
      .compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = module.get(PrismaService);
  });
  afterAll(async () => {
    await app?.close();
    await stopTestDatabase();
  });
  it('applies, rejects, resubmits, approves, accepts a verified invitation and protects the last owner', async () => {
    const register = async (email: string) =>
      (
        await request(app.getHttpServer())
          .post('/auth/register')
          .send({ email, name: 'User', password: 'Password123!' })
          .expect(201)
      ).body as { accessToken: string; user: { id: string } };
    const owner = await register('owner@example.com');
    const admin = await register('admin@example.com');
    const member = await register('member@example.com');
    await prisma.user.update({
      where: { id: admin.user.id },
      data: { role: 'ADMIN' },
    });
    const applied = await request(app.getHttpServer())
      .post('/brand-applications')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .field('name', 'New brand')
      .field('contactName', 'Contact')
      .field('contactEmail', 'owner@example.com')
      .attach('logo', Buffer.from([0xff, 0xd8, 0xff, 1]), 'logo.jpg')
      .attach('document', Buffer.from('%PDF-1.4 proof'), 'document.pdf')
      .expect(201);
    const id = applied.body.id as string;
    const review = (action: string) =>
      request(app.getHttpServer())
        .post(`/admin/brands/${id}/review`)
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({ action, reason: 'Review reason' });
    await request(app.getHttpServer())
      .get(`/brand/${id}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/admin/brand-applications/${id}/document`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(403);
    await review('reject').expect(201);
    await request(app.getHttpServer())
      .patch(`/brand-applications/${id}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ description: 'Corrected application' })
      .expect(200);
    await review('approve').expect(201);
    await review('approve').expect(409);
    for (const invalid of [
      { name: null },
      { name: '   ' },
      { contactEmail: null },
    ])
      await request(app.getHttpServer())
        .patch(`/brand/${id}`)
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .send(invalid)
        .expect(400);
    const invitation = await request(app.getHttpServer())
      .post(`/brand/${id}/invites`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ email: 'member@example.com', role: 'MEMBER' })
      .expect(201);
    const accept = () =>
      request(app.getHttpServer())
        .post('/brand-invites/accept')
        .set('Authorization', `Bearer ${member.accessToken}`)
        .send({ token: invitation.body.token });
    await accept().expect(403);
    await prisma.user.update({
      where: { id: member.user.id },
      data: { emailVerified: true },
    });
    await accept().expect(201);
    await accept().expect(409);
    const members = await prisma.brandMember.findMany({
      where: { brandId: id },
    });
    const ownerMember = members.find((m) => m.userId === owner.user.id)!;
    await request(app.getHttpServer())
      .delete(`/brand/${id}/members/${ownerMember.id}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(409);
    await request(app.getHttpServer())
      .patch(`/brand/${id}`)
      .set('Authorization', `Bearer ${member.accessToken}`)
      .send({ name: 'Hijack' })
      .expect(403);
    await review('suspend').expect(201);
    await request(app.getHttpServer())
      .get(`/brand/${id}`)
      .set('Authorization', `Bearer ${member.accessToken}`)
      .expect(403);
    await review('reinstate').expect(201);
    expect(
      await prisma.auditLog.count({ where: { brandId: id } }),
    ).toBeGreaterThanOrEqual(7);
    await request(app.getHttpServer())
      .post('/brands')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({ name: 'Retired' })
      .expect(403);
  });
});
