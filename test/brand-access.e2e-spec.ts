import {
  Controller,
  Get,
  INestApplication,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { BrandStatus } from '../generated/prisma';
import { AppModule } from '../src/app.module';
import {
  BrandMemberGuard,
  type BrandAccessRequest,
} from '../src/brands/brand-member.guard';
import { BrandRole } from '../src/brands/brand-role.decorator';
import { BrandsModule } from '../src/brands/brands.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.service';
import { startTestDatabase, stopTestDatabase } from './setup-db';

// Exercise the reusable guard through Nest and the real JWT guard. These routes
// are test-only; D5/T4 supply the production brand controllers.
@Controller('test/brand/:brandId')
class BrandProbeController {
  @Get('member')
  @UseGuards(BrandMemberGuard)
  member(@Req() req: BrandAccessRequest) {
    return req.brandMembership;
  }
  @Get('owner')
  @BrandRole('OWNER')
  owner() {
    return { allowed: true };
  }
}

describe('Brand access and account data', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let redis: RedisService;
  let owner: { id: string; token: string };
  let member: { id: string; token: string };
  let stranger: { id: string; token: string };
  let brandId: string;
  const password = 'Password123!';
  beforeAll(async () => {
    await startTestDatabase();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule, BrandsModule],
      controllers: [BrandProbeController],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = moduleRef.get(PrismaService);
    redis = moduleRef.get(RedisService);
  });
  async function account(email: string) {
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, name: 'Team user', password })
      .expect(201);
    return {
      id: res.body.user.id as string,
      token: res.body.accessToken as string,
    };
  }
  beforeEach(async () => {
    await prisma.truncateAll();
    await prisma.accountDeletionTask.deleteMany();
    await redis.client.flushdb();
    owner = await account('owner@example.com');
    member = await account('member@example.com');
    stranger = await account('stranger@example.com');
    const brand = await prisma.brand.create({
      data: {
        name: 'Team brand',
        status: 'ACTIVE',
        contactEmail: 'owner@example.com',
        contactName: 'Private contact',
        websiteUrl: 'https://example.com',
        members: {
          create: [
            { userId: owner.id, role: 'OWNER' },
            { userId: member.id, role: 'MEMBER' },
          ],
        },
      },
    });
    brandId = brand.id;
  });
  afterAll(async () => {
    await app?.close();
    await stopTestDatabase();
  });
  const get = (path: string, token: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${token}`);
  it('requires authentication, hides other brands and does not grant global admins a bypass', async () => {
    await request(app.getHttpServer())
      .get(`/test/brand/${brandId}/member`)
      .expect(401);
    await get(`/test/brand/${brandId}/member`, stranger.token).expect(404);
    await get(`/test/brand/${randomUUID()}/member`, owner.token).expect(404);
    await prisma.user.update({
      where: { id: stranger.id },
      data: { role: 'ADMIN' },
    });
    await get(`/test/brand/${brandId}/owner`, stranger.token).expect(404);
  });
  it('allows members and owners but restricts OWNER routes', async () => {
    await get(`/test/brand/${brandId}/member`, member.token)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          brandId,
          userId: member.id,
          role: 'MEMBER',
        });
      });
    await get(`/test/brand/${brandId}/owner`, member.token).expect(403);
    await get(`/test/brand/${brandId}/owner`, owner.token).expect(200);
    await prisma.brandMember.update({
      where: { brandId_userId: { brandId, userId: owner.id } },
      data: { role: 'MEMBER' },
    });
    await get(`/test/brand/${brandId}/owner`, owner.token).expect(403);
    await prisma.brandMember.delete({
      where: { brandId_userId: { brandId, userId: member.id } },
    });
    await get(`/test/brand/${brandId}/member`, member.token).expect(404);
  });
  it.each([BrandStatus.PENDING, BrandStatus.SUSPENDED, BrandStatus.REJECTED])(
    'blocks members of %s brands without exposing status to outsiders',
    async (status) => {
      await prisma.brand.update({ where: { id: brandId }, data: { status } });
      await get(`/test/brand/${brandId}/member`, owner.token).expect(403);
      await get(`/test/brand/${brandId}/member`, stranger.token).expect(404);
    },
  );
  it('returns current memberships and statuses only on /auth/me, without private contacts', async () => {
    await prisma.brand.update({
      where: { id: brandId },
      data: { status: 'PENDING' },
    });
    const response = await get('/auth/me', owner.token).expect(200);
    expect(response.body.brands).toEqual([
      {
        id: brandId,
        name: 'Team brand',
        status: 'PENDING',
        role: 'OWNER',
        logoUrl: null,
        websiteUrl: 'https://example.com',
      },
    ]);
    expect(response.body.brands[0]).not.toHaveProperty('contactEmail');
    expect(
      (await get('/auth/me', stranger.token).expect(200)).body.brands,
    ).toEqual([]);
  });
  it('exports owned brand data without invitation secrets and erases a departing sole owner', async () => {
    await prisma.brandInvite.create({
      data: {
        brandId,
        email: 'invitee@example.com',
        invitedById: owner.id,
        tokenHash: 'private-invite-hash',
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    const product = await prisma.product.create({
      data: { brandId, name: 'Piece', sku: 'TEAM', gtin: '00614141000418' },
    });
    const claim = await prisma.ownershipClaim.create({
      data: {
        brandId,
        productId: product.id,
        userId: owner.id,
        method: 'RECEIPT',
        status: 'REJECTED',
        decidedBy: 'ADMIN',
      },
    });
    await prisma.claimDispute.create({
      data: {
        claimId: claim.id,
        userId: owner.id,
        reason: 'Private dispute reason',
      },
    });
    await prisma.auditLog.create({
      data: {
        actorId: owner.id,
        brandId,
        action: 'test',
        entityType: 'Brand',
        entityId: brandId,
        metadata: { private: 'Private audit text' },
      },
    });
    const exported = await get('/me/export', owner.token).expect(200);
    for (const key of [
      'brandMemberships',
      'brandInvites',
      'claimDisputes',
      'auditLogs',
      'brandContacts',
    ])
      expect(exported.body[key]).toHaveLength(1);
    expect(exported.body.brandContacts[0].contactEmail).toBe(
      'owner@example.com',
    );
    expect(JSON.stringify(exported.body)).not.toMatch(
      /private-invite-hash|invitee@example.com|Private audit text/,
    );
    const outsiderExport = await get('/me/export', stranger.token).expect(200);
    for (const key of [
      'brandMemberships',
      'brandInvites',
      'claimDisputes',
      'auditLogs',
      'brandContacts',
    ])
      expect(outsiderExport.body[key]).toEqual([]);
    await request(app.getHttpServer())
      .delete('/me')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ password })
      .expect(200);
    expect(
      await prisma.brand.findUnique({ where: { id: brandId } }),
    ).toMatchObject({
      status: 'SUSPENDED',
      contactEmail: null,
      contactName: null,
    });
    expect(
      await prisma.brandMember.count({ where: { userId: owner.id } }),
    ).toBe(0);
    expect(
      await prisma.brandMember.count({ where: { userId: member.id } }),
    ).toBe(1);
    expect(await prisma.brandInvite.count()).toBe(0);
    expect(
      await prisma.claimDispute.findUnique({ where: { claimId: claim.id } }),
    ).toMatchObject({ reason: 'Deleted user', resolutionReason: null });
    expect(await prisma.auditLog.findFirst()).toMatchObject({
      actorId: null,
      metadata: null,
    });
    await get(`/test/brand/${brandId}/member`, owner.token).expect(401);
  });
  it('keeps an active brand when another owner remains', async () => {
    await prisma.brandMember.update({
      where: { brandId_userId: { brandId, userId: member.id } },
      data: { role: 'OWNER' },
    });
    await request(app.getHttpServer())
      .delete('/me')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ password })
      .expect(200);
    expect(
      await prisma.brand.findUnique({ where: { id: brandId } }),
    ).toMatchObject({ status: 'ACTIVE' });
    await get(`/test/brand/${brandId}/owner`, member.token).expect(200);
  });
  it('suspends the brand when both owners delete concurrently', async () => {
    await prisma.brandMember.update({
      where: { brandId_userId: { brandId, userId: member.id } },
      data: { role: 'OWNER' },
    });
    const responses = await Promise.all(
      [owner, member].map((user) =>
        request(app.getHttpServer())
          .delete('/me')
          .set('Authorization', `Bearer ${user.token}`)
          .send({ password }),
      ),
    );
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(
      await prisma.brand.findUnique({ where: { id: brandId } }),
    ).toMatchObject({ status: 'SUSPENDED' });
    expect(await prisma.brandMember.count({ where: { brandId } })).toBe(0);
  });
  it('exports and erases received invitations only after contact verification', async () => {
    await prisma.brandInvite.create({
      data: {
        brandId,
        email: 'STRANGER@example.com',
        invitedById: owner.id,
        tokenHash: 'private-received-hash',
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    expect(
      (await get('/me/export', stranger.token).expect(200)).body.brandInvites,
    ).toEqual([]);
    await prisma.user.update({
      where: { id: stranger.id },
      data: { emailVerified: true },
    });
    expect(
      (await get('/me/export', stranger.token).expect(200)).body.brandInvites,
    ).toHaveLength(1);
    await request(app.getHttpServer())
      .delete('/me')
      .set('Authorization', `Bearer ${stranger.token}`)
      .send({ password })
      .expect(200);
    expect(await prisma.brandInvite.count()).toBe(0);
    expect(
      await prisma.brand.findUnique({ where: { id: brandId } }),
    ).toMatchObject({ status: 'ACTIVE' });
  });
});
