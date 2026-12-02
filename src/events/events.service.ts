import {
  Injectable,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { Prisma } from '../../generated/prisma';
import { PrismaService } from '../prisma/prisma.service';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import { PointsService } from '../points/points.service';

/** Stores private events and aggregates scoped analytics. */
@Injectable()
export class EventsService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private readonly logger = new Logger(EventsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly limits: RateLimitService,
    private readonly points: PointsService,
  ) {}
  onApplicationBootstrap() {
    this.timer = setInterval(() => {
      void this.rollup().catch(() => this.logger.error('Event rollup failed'));
    }, 3600000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }
  record(
    data: Prisma.EventUncheckedCreateInput,
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    return data.dedupeKey
      ? tx.event.upsert({
          where: { dedupeKey: data.dedupeKey },
          create: data,
          update: {},
        })
      : tx.event.create({ data });
  }
  async signed(userId: string, cardId: string, type: string, channel: string) {
    await this.limits.take([
      { scope: 'events', identity: userId, limit: 60, windowMs: 60000 },
    ]);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR NO KEY UPDATE`;
      const card = await tx.digitalCard.findFirst({
        where: {
          id: cardId,
          userId,
          user: { deletedAt: null, status: 'ACTIVE' },
        },
        select: { id: true, product: { select: { brandId: true } } },
      });
      if (!card) throw new NotFoundException();
      await this.record(
        { userId, cardId, brandId: card.product.brandId, type, channel },
        tx,
      );
      return { accepted: true };
    });
  }
  async view(slug: string, ip: string, viewerId?: string) {
    await this.limits.take([
      { scope: 'public-events', identity: ip, limit: 60, windowMs: 60000 },
    ]);
    return this.prisma.$transaction(async (tx) => {
      const share = await tx.shareLink.findUnique({
        where: { slug },
        include: { card: { include: { user: true, product: true } } },
      });
      if (
        !share ||
        share.revokedAt ||
        !share.card.ownershipVerifiedAt ||
        share.card.user.deletedAt ||
        share.card.user.status !== 'ACTIVE'
      )
        throw new NotFoundException();
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${share.card.userId} FOR NO KEY UPDATE`;
      const active = await tx.user.findFirst({
        where: { id: share.card.userId, deletedAt: null, status: 'ACTIVE' },
      });
      if (!active) throw new NotFoundException();
      if (viewerId === share.card.userId) return { accepted: false };
      const day = new Date().toISOString().slice(0, 10);
      const visitorHash = createHmac(
        'sha256',
        this.config.getOrThrow<string>('JWT_SECRET'),
      )
        .update(`visitor:${day}:${ip}`)
        .digest('hex');
      await this.record(
        {
          userId: share.card.userId,
          cardId: share.cardId,
          brandId: share.card.product.brandId,
          type: 'VIEW',
          visitorHash,
          dedupeKey: `view:${day}:${slug}:${visitorHash}`,
        },
        tx,
      );
      const views = await tx.event.count({
        where: { cardId: share.cardId, type: 'VIEW' },
      });
      if (views >= 10)
        await this.points.earn(
          share.card.userId,
          'TEN_VIEWS',
          `${share.cardId}:${Math.floor(views / 10)}`,
          share.card.product.brandId,
          tx,
        );
      return { accepted: true };
    });
  }
  activity(userId: string) {
    return this.prisma.event.findMany({
      where: { userId },
      select: {
        id: true,
        type: true,
        channel: true,
        cardId: true,
        createdAt: true,
      },
      take: 100,
      orderBy: { createdAt: 'desc' },
    });
  }
  async impact(userId: string) {
    const [cards, verified, shares, views] = await Promise.all([
      this.prisma.digitalCard.count({ where: { userId } }),
      this.prisma.digitalCard.count({
        where: { userId, ownershipVerifiedAt: { not: null } },
      }),
      this.prisma.shareLink.count({
        where: { card: { userId }, revokedAt: null },
      }),
      this.prisma.event.count({ where: { userId, type: 'VIEW' } }),
    ]);
    return { cards, verified, shares, views };
  }
  async stats(userId: string, cardId: string) {
    if (
      !(await this.prisma.digitalCard.findFirst({
        where: { id: cardId, userId },
      }))
    )
      throw new NotFoundException();
    return this.prisma.event.groupBy({
      by: ['type', 'channel'],
      where: { cardId },
      _count: { _all: true },
    });
  }
  funnel(brandId?: string) {
    return this.prisma.event.groupBy({
      by: ['type'],
      where: { brandId },
      _count: { _all: true },
    });
  }
  channels(brandId?: string) {
    return this.prisma.event.groupBy({
      by: ['channel'],
      where: { brandId },
      _count: { _all: true },
    });
  }
  topProducts(brandId?: string) {
    return this.prisma.$queryRaw<
      { productId: string; name: string; events: number }[]
    >(
      Prisma.sql`SELECT p.id AS "productId",p.name,COUNT(*)::integer AS events FROM "Event" e JOIN "DigitalCard" c ON c.id=e."cardId" JOIN "Product" p ON p.id=c."productId" ${brandId ? Prisma.sql`WHERE e."brandId"=${brandId}` : Prisma.empty} GROUP BY p.id,p.name ORDER BY COUNT(*) DESC,p.id LIMIT 20`,
    );
  }
  rollup(): Promise<void> {
    if (!this.running)
      this.running = this.aggregate().finally(() => {
        this.running = undefined;
      });
    return this.running;
  }
  private async aggregate() {
    await this.prisma.$executeRaw`
    INSERT INTO "EventDaily" ("day","brandId","type","channel","count")
    SELECT "createdAt"::date,COALESCE("brandId",''),"type","channel",COUNT(*)::integer FROM "Event"
    WHERE "createdAt" < CURRENT_DATE GROUP BY 1,2,3,4
    ON CONFLICT ("day","brandId","type","channel") DO UPDATE SET "count"=EXCLUDED."count"`;
  }
}
