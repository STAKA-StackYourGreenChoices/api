import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

/** Serializes ledger changes with account deletion and concurrent awards. */
@Injectable()
export class PointsService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private readonly logger = new Logger(PointsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}
  onApplicationBootstrap() {
    this.timer = setInterval(() => {
      void this.expire().catch(() => this.logger.error('Points expiry failed'));
    }, 3600000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }
  private async lock(tx: Prisma.TransactionClient, userId: string) {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR NO KEY UPDATE`;
    const user = await tx.user.findFirst({
      where: { id: userId, deletedAt: null, status: 'ACTIVE' },
    });
    if (!user) throw new NotFoundException('Account unavailable');
    return user;
  }
  private expiry() {
    const expiry = new Date();
    expiry.setUTCFullYear(expiry.getUTCFullYear() + 1);
    return expiry;
  }
  async pieceVerified(userId: string, productId: string) {
    const card = await this.prisma.digitalCard.findFirst({
      where: {
        userId,
        productId,
        ownershipVerifiedAt: { not: null },
        user: { deletedAt: null, status: 'ACTIVE' },
      },
      select: { id: true, product: { select: { brandId: true } } },
    });
    if (card)
      return this.earn(userId, 'PIECE_VERIFIED', card.id, card.product.brandId);
    return null;
  }
  wardrobeShared(
    userId: string,
    shareId: string,
    tx?: Prisma.TransactionClient,
  ) {
    void shareId;
    return this.earn(userId, 'WARDROBE_SHARED', userId, undefined, tx);
  }
  async reconcile() {
    let cursor: string | undefined;
    for (;;) {
      const cards = await this.prisma.digitalCard.findMany({
        where: {
          ownershipVerifiedAt: { not: null },
          user: { deletedAt: null, status: 'ACTIVE' },
        },
        orderBy: { id: 'asc' },
        take: 100,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: {
          id: true,
          userId: true,
          product: { select: { brandId: true } },
          shareLink: { select: { id: true } },
        },
      });
      if (!cards.length) break;
      for (const card of cards) {
        await this.earn(
          card.userId,
          'PIECE_VERIFIED',
          card.id,
          card.product.brandId,
        );
        if (card.shareLink)
          await this.earn(
            card.userId,
            'FIRST_SHARE',
            card.id,
            card.product.brandId,
          );
      }
      cursor = cards[cards.length - 1].id;
    }
  }
  async earn(
    userId: string,
    ruleKey: string,
    sourceId: string,
    brandId?: string,
    client?: Prisma.TransactionClient,
  ) {
    const work = async (tx: Prisma.TransactionClient) => {
      await this.lock(tx, userId);
      await this.expireUser(tx, userId);
      const actionKey = `earn:${userId}:${ruleKey}:${sourceId}`;
      const existing = await tx.pointsEntry.findUnique({
        where: { actionKey },
      });
      if (existing) return existing;
      const rule = await tx.rewardRule.findUnique({ where: { key: ruleKey } });
      if (!rule?.enabled) return null;
      const day = new Date();
      day.setUTCHours(0, 0, 0, 0);
      const earned = await tx.pointsEntry.aggregate({
        where: {
          userId,
          brandId: brandId ?? null,
          ruleKey: { not: null },
          amount: { gt: 0 },
          createdAt: { gte: day },
        },
        _sum: { amount: true },
      });
      const amount = Math.max(
        0,
        Math.min(rule.points, rule.dailyCap - (earned._sum.amount ?? 0)),
      );
      const entry = await tx.pointsEntry.create({
        data: {
          userId,
          brandId,
          ruleKey,
          actionKey,
          amount,
          remaining: amount,
          expiresAt: this.expiry(),
        },
      });
      await tx.user.update({
        where: { id: userId },
        data: { pointsBalance: { increment: amount } },
      });
      return entry;
    };
    return client ? work(client) : this.prisma.$transaction(work);
  }
  async reverse(entryId: string, reason: string) {
    const entry = await this.prisma.pointsEntry.findUnique({
      where: { id: entryId },
    });
    if (!entry) throw new NotFoundException();
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, entry.userId);
      const current = await tx.pointsEntry.findUniqueOrThrow({
        where: { id: entryId },
      });
      if (current.amount <= 0)
        throw new BadRequestException('Only credits can be reversed');
      if (current.reversedAt) return { success: true };
      await tx.pointsEntry.update({
        where: { id: entryId },
        data: { remaining: 0, reversedAt: new Date() },
      });
      const expired = await tx.pointsEntry.findUnique({
        where: { actionKey: `expire:${entryId}` },
      });
      const amount = -(current.amount + (expired?.amount ?? 0));
      await tx.pointsEntry.create({
        data: {
          userId: entry.userId,
          brandId: entry.brandId,
          actionKey: `reverse:${entryId}`,
          amount,
          reason,
        },
      });
      await tx.user.update({
        where: { id: entry.userId },
        data: { pointsBalance: { increment: amount } },
      });
      return { success: true };
    });
  }
  async spend(
    userId: string,
    amount: number,
    key: string,
    tx: Prisma.TransactionClient,
  ) {
    if (!Number.isSafeInteger(amount) || amount <= 0)
      throw new BadRequestException();
    await this.lock(tx, userId);
    await this.expireUser(tx, userId);
    const actionKey = `spend:${userId}:${key}`;
    const previous = await tx.pointsEntry.findUnique({ where: { actionKey } });
    if (previous) {
      if (previous.amount !== -amount)
        throw new ConflictException('Idempotency key reused');
      return previous;
    }
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.pointsBalance < amount)
      throw new UnprocessableEntityException('Not enough points');
    let left = amount;
    const credits = await tx.pointsEntry.findMany({
      where: { userId, remaining: { gt: 0 } },
      orderBy: [{ expiresAt: 'asc' }, { createdAt: 'asc' }],
    });
    for (const credit of credits) {
      const used = Math.min(left, credit.remaining);
      await tx.pointsEntry.update({
        where: { id: credit.id },
        data: { remaining: { decrement: used } },
      });
      left -= used;
      if (!left) break;
    }
    if (left) throw new ConflictException('Points ledger is inconsistent');
    const entry = await tx.pointsEntry.create({
      data: { userId, actionKey, amount: -amount },
    });
    await tx.user.update({
      where: { id: userId },
      data: { pointsBalance: { decrement: amount } },
    });
    return entry;
  }
  async adjust(
    actorId: string,
    userId: string,
    amount: number,
    reason: string,
    key: string,
  ) {
    if (!Number.isSafeInteger(amount) || amount === 0)
      throw new BadRequestException('Adjustment must be a nonzero integer');
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, userId);
      await this.expireUser(tx, userId);
      const actionKey = `adjust:${userId}:${key}`;
      const previous = await tx.pointsEntry.findUnique({
        where: { actionKey },
      });
      if (previous) {
        if (previous.amount !== amount || previous.reason !== reason)
          throw new ConflictException('Idempotency key reused');
        return previous;
      }
      const debit =
        amount < 0
          ? await this.spend(userId, -amount, `adjust:${key}`, tx)
          : null;
      if (!debit) {
        await tx.user.update({
          where: { id: userId },
          data: { pointsBalance: { increment: amount } },
        });
      }
      const entry = debit
        ? await tx.pointsEntry.update({
            where: { id: debit.id },
            data: { actionKey, reason },
          })
        : await tx.pointsEntry.create({
            data: {
              userId,
              actionKey,
              amount,
              remaining: Math.max(0, amount),
              reason,
              expiresAt: amount > 0 ? this.expiry() : null,
            },
          });
      await this.audit.record(
        {
          actorId,
          action: 'points.adjusted',
          entityType: 'User',
          entityId: userId,
          metadata: { amount, requestId: key },
        },
        tx,
      );
      return { ...entry, amount };
    });
  }
  async history(userId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, userId);
      await this.expireUser(tx, userId);
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { pointsBalance: true },
      });
      const entries = await tx.pointsEntry.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      return { balance: user.pointsBalance, entries };
    });
  }
  private async expireUser(tx: Prisma.TransactionClient, userId: string) {
    const due = await tx.pointsEntry.findMany({
      where: { userId, remaining: { gt: 0 }, expiresAt: { lte: new Date() } },
    });
    for (const entry of due) {
      await tx.pointsEntry.update({
        where: { id: entry.id },
        data: { remaining: 0 },
      });
      await tx.pointsEntry.create({
        data: {
          userId,
          brandId: entry.brandId,
          actionKey: `expire:${entry.id}`,
          amount: -entry.remaining,
          reason: 'Expired',
        },
      });
      await tx.user.update({
        where: { id: userId },
        data: { pointsBalance: { decrement: entry.remaining } },
      });
    }
  }
  expire(): Promise<void> {
    if (!this.running)
      this.running = this.expireBatch().finally(() => {
        this.running = undefined;
      });
    return this.running;
  }
  private async expireBatch() {
    await this.reconcile();
    const users = await this.prisma.pointsEntry.findMany({
      where: {
        remaining: { gt: 0 },
        expiresAt: { lte: new Date() },
        user: { deletedAt: null, status: 'ACTIVE' },
      },
      distinct: ['userId'],
      select: { userId: true },
      take: 100,
    });
    for (const user of users)
      await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, user.userId);
        await this.expireUser(tx, user.userId);
      });
  }
}
