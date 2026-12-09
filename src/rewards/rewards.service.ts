import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { parse } from 'csv-parse/sync';
import {
  BrandStatus,
  Prisma,
  RewardStatus,
  VoucherStatus,
} from '../../generated/prisma';
import { AuditService } from '../audit/audit.service';
import { PointsService } from '../points/points.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  AdminRewardQueryDto,
  CodeUploadReportDto,
  ManagedRewardDto,
  RedemptionDto,
  RewardDto,
  RewardInputDto,
  RewardStatsDto,
  RewardStockDto,
  UpdateRewardDto,
} from './rewards.dto';
import { VoucherCipher } from './voucher-cipher';

const MAX_CODES_PER_UPLOAD = 10_000;
const CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
const KEY_PATTERN = /^[\x21-\x7e]{8,128}$/;
const DAY = 24 * 60 * 60 * 1000;

const rewardInclude = {
  brand: {
    select: { id: true, name: true, logoUrl: true, websiteUrl: true },
  },
} satisfies Prisma.RewardInclude;
type RewardRow = Prisma.RewardGetPayload<{ include: typeof rewardInclude }>;

/** Rewards shoppers may see and redeem right now. */
export function visibleRewardWhere(now: Date): Prisma.RewardWhereInput {
  return {
    status: RewardStatus.ACTIVE,
    disabledAt: null,
    brand: { status: BrandStatus.ACTIVE },
    AND: [
      { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
      { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
    ],
  };
}

const unexpired = (now: Date): Prisma.VoucherCodeWhereInput => ({
  status: VoucherStatus.AVAILABLE,
  OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
});

@Injectable()
export class RewardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly points: PointsService,
    private readonly cipher: VoucherCipher,
    private readonly audit: AuditService,
  ) {}

  /* ---------- Brand side ---------- */

  async listForBrand(brandId: string): Promise<ManagedRewardDto[]> {
    const rows = await this.prisma.reward.findMany({
      where: { brandId },
      include: rewardInclude,
      orderBy: { createdAt: 'desc' },
    });
    return this.presentManaged(rows);
  }

  async getForBrand(brandId: string, id: string): Promise<ManagedRewardDto> {
    const row = await this.managedRow(id, { brandId });
    return (await this.presentManaged([row]))[0];
  }

  async create(
    brandId: string,
    actorId: string,
    dto: RewardInputDto,
  ): Promise<ManagedRewardDto> {
    this.checkWindow(dto.startsAt, dto.endsAt);
    const row = await this.prisma.reward.create({
      data: { ...dto, brandId },
      include: rewardInclude,
    });
    await this.audit.record({
      actorId,
      action: 'reward.create',
      entityType: 'Reward',
      entityId: row.id,
      brandId,
    });
    return (await this.presentManaged([row]))[0];
  }

  async update(
    brandId: string,
    id: string,
    actorId: string,
    dto: UpdateRewardDto,
  ): Promise<ManagedRewardDto> {
    const current = await this.managedRow(id, { brandId });
    if (current.disabledAt && dto.status === RewardStatus.ACTIVE) {
      throw new ForbiddenException(
        `STAKA switched this reward off: ${current.disabledReason ?? 'no reason given'}`,
      );
    }
    this.checkWindow(
      dto.startsAt ?? current.startsAt ?? undefined,
      dto.endsAt ?? current.endsAt ?? undefined,
    );
    const row = await this.prisma.reward.update({
      where: { id },
      data: dto,
      include: rewardInclude,
    });
    await this.audit.record({
      actorId,
      action: 'reward.update',
      entityType: 'Reward',
      entityId: id,
      brandId,
    });
    return (await this.presentManaged([row]))[0];
  }

  /** Deletes an unused reward; one with redemptions is archived instead. */
  async remove(brandId: string, id: string, actorId: string): Promise<void> {
    await this.managedRow(id, { brandId });
    const used = await this.prisma.redemption.count({
      where: { rewardId: id },
    });
    if (used > 0) {
      await this.prisma.reward.update({
        where: { id },
        data: { status: RewardStatus.ARCHIVED },
      });
    } else {
      await this.prisma.reward.delete({ where: { id } });
    }
    await this.audit.record({
      actorId,
      action: used > 0 ? 'reward.archive' : 'reward.delete',
      entityType: 'Reward',
      entityId: id,
      brandId,
    });
  }

  /**
   * Adds voucher codes from a CSV with a `code` column and an optional
   * `expires_at` (ISO date). Codes already on the reward are skipped.
   */
  async uploadCodes(
    brandId: string,
    id: string,
    actorId: string,
    file: Buffer,
  ): Promise<CodeUploadReportDto> {
    await this.managedRow(id, { brandId });
    let records: Record<string, string>[];
    try {
      records = parse(file, {
        columns: (header: string[]) =>
          header.map((name) => name.trim().toLowerCase()),
        bom: true,
        skip_empty_lines: true,
        trim: true,
      });
    } catch (error) {
      throw new BadRequestException(
        `Could not read the CSV: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
    if (records.length === 0) {
      throw new BadRequestException('The CSV has no codes');
    }
    if (!('code' in records[0])) {
      throw new BadRequestException(
        'The CSV needs a "code" column (and optionally "expires_at")',
      );
    }
    if (records.length > MAX_CODES_PER_UPLOAD) {
      throw new BadRequestException(
        `Upload at most ${MAX_CODES_PER_UPLOAD} codes at a time`,
      );
    }

    const now = new Date();
    const errors: CodeUploadReportDto['errors'] = [];
    const seen = new Set<string>();
    const rows: Prisma.VoucherCodeCreateManyInput[] = [];
    let duplicates = 0;
    records.forEach((record, index) => {
      const row = index + 2;
      const code = record.code ?? '';
      if (!CODE_PATTERN.test(code)) {
        errors.push({
          row,
          message:
            'A code is 3-64 letters, digits, - or _, starting with a letter or digit',
        });
        return;
      }
      let expiresAt: Date | null = null;
      if (record.expires_at) {
        expiresAt = new Date(record.expires_at);
        if (Number.isNaN(expiresAt.getTime())) {
          errors.push({
            row,
            message: 'expires_at must be a date like 2027-03-31',
          });
          return;
        }
        if (expiresAt <= now) {
          errors.push({ row, message: 'expires_at is in the past' });
          return;
        }
      }
      const codeHash = this.cipher.hash(code);
      if (seen.has(codeHash)) {
        duplicates += 1;
        return;
      }
      seen.add(codeHash);
      rows.push({
        rewardId: id,
        codeHash,
        codeEncrypted: this.cipher.encrypt(code),
        last4: code.slice(-4),
        expiresAt,
      });
    });

    const existing = new Set(
      (
        await this.prisma.voucherCode.findMany({
          where: {
            rewardId: id,
            codeHash: { in: rows.map((r) => r.codeHash) },
          },
          select: { codeHash: true },
        })
      ).map((c) => c.codeHash),
    );
    const fresh = rows.filter((r) => !existing.has(r.codeHash));
    duplicates += rows.length - fresh.length;
    const { count } = await this.prisma.voucherCode.createMany({
      data: fresh,
      skipDuplicates: true,
    });
    duplicates += fresh.length - count;

    await this.audit.record({
      actorId,
      action: 'reward.codes.upload',
      entityType: 'Reward',
      entityId: id,
      brandId,
      metadata: { added: count, duplicates },
    });
    return { added: count, duplicates, errors };
  }

  async stats(brandId: string, id: string): Promise<RewardStatsDto> {
    await this.managedRow(id, { brandId });
    const since = new Date(Date.now() - 30 * DAY);
    const [stock, totals, recent, shoppers] = await Promise.all([
      this.stock([id]),
      this.prisma.redemption.aggregate({
        where: { rewardId: id },
        _count: true,
        _sum: { pointsSpent: true },
      }),
      this.prisma.redemption.count({
        where: { rewardId: id, createdAt: { gte: since } },
      }),
      this.prisma.redemption.groupBy({
        by: ['userId'],
        where: { rewardId: id },
      }),
    ]);
    return {
      stock: stock.get(id)!,
      redemptions: totals._count,
      redemptionsLast30Days: recent,
      pointsSpent: totals._sum.pointsSpent ?? 0,
      uniqueShoppers: shoppers.length,
    };
  }

  /* ---------- STAKA admins ---------- */

  async listForAdmin(query: AdminRewardQueryDto): Promise<ManagedRewardDto[]> {
    const rows = await this.prisma.reward.findMany({
      where: {
        ...(query.brandId ? { brandId: query.brandId } : {}),
        ...(query.status ? { status: query.status } : {}),
      },
      include: rewardInclude,
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    return this.presentManaged(rows);
  }

  async setDisabled(
    id: string,
    actorId: string,
    reason: string | null,
  ): Promise<ManagedRewardDto> {
    const current = await this.managedRow(id, {});
    const row = await this.prisma.reward.update({
      where: { id },
      data: reason
        ? { disabledAt: new Date(), disabledReason: reason.trim() }
        : { disabledAt: null, disabledReason: null },
      include: rewardInclude,
    });
    await this.audit.record({
      actorId,
      action: reason ? 'reward.deactivate' : 'reward.reactivate',
      entityType: 'Reward',
      entityId: id,
      brandId: current.brandId,
      metadata: reason ? { reason } : undefined,
    });
    return (await this.presentManaged([row]))[0];
  }

  /* ---------- Shoppers ---------- */

  async listVisible(): Promise<RewardDto[]> {
    const now = new Date();
    const rows = await this.prisma.reward.findMany({
      where: visibleRewardWhere(now),
      include: rewardInclude,
      orderBy: [{ pointsCost: 'asc' }, { createdAt: 'desc' }],
    });
    const stock = await this.stock(rows.map((r) => r.id));
    return rows.map((row) => this.present(row, stock.get(row.id)!));
  }

  async getVisible(id: string): Promise<RewardDto> {
    const row = await this.prisma.reward.findFirst({
      where: { ...visibleRewardWhere(new Date()), id },
      include: rewardInclude,
    });
    if (!row) throw new NotFoundException('Reward not found');
    const stock = await this.stock([id]);
    return this.present(row, stock.get(id)!);
  }

  /**
   * Exchanges points for one voucher code. The Idempotency-Key makes a
   * retried request return the first result instead of redeeming twice.
   * Out of stock or the per-shopper limit: 409. Not enough points: 422.
   */
  async redeem(
    rewardId: string,
    userId: string,
    idempotencyKey: string | undefined,
  ): Promise<{ redemption: RedemptionDto; created: boolean }> {
    const key = idempotencyKey?.trim();
    if (!key || !KEY_PATTERN.test(key)) {
      throw new BadRequestException(
        'Send an Idempotency-Key header (8-128 visible characters, e.g. a UUID)',
      );
    }

    const replay = await this.findByKey(userId, key, rewardId);
    if (replay) return { redemption: replay, created: false };

    let redemptionId: string;
    let replayed = false;
    try {
      redemptionId = await this.prisma.$transaction(async (tx) => {
        // One redemption at a time per shopper keeps the limit and balance exact.
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;

        // A retry that waited on the lock above: hand back the first result.
        const prior = await tx.redemption.findUnique({
          where: { userId_idempotencyKey: { userId, idempotencyKey: key } },
          select: { id: true },
        });
        if (prior) {
          replayed = true;
          return prior.id;
        }

        const now = new Date();
        const reward = await tx.reward.findFirst({
          where: { ...visibleRewardWhere(now), id: rewardId },
          select: {
            id: true,
            pointsCost: true,
            maxPerUser: true,
            brandId: true,
          },
        });
        if (!reward) throw new NotFoundException('Reward not found');

        const already = await tx.redemption.count({
          where: { userId, rewardId },
        });
        if (already >= reward.maxPerUser) {
          throw new ConflictException(
            reward.maxPerUser === 1
              ? 'You have already redeemed this reward'
              : `You can redeem this reward ${reward.maxPerUser} times`,
          );
        }

        const [code] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "VoucherCode"
          WHERE "rewardId" = ${rewardId}
            AND status = 'AVAILABLE'
            AND ("expiresAt" IS NULL OR "expiresAt" > ${now})
          ORDER BY "expiresAt" ASC NULLS LAST, "createdAt" ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED`;
        if (!code) {
          throw new ConflictException('This reward is out of stock');
        }

        const redemption = await tx.redemption.create({
          data: {
            userId,
            rewardId,
            voucherCodeId: code.id,
            pointsSpent: reward.pointsCost,
            idempotencyKey: key,
          },
          select: { id: true },
        });
        await this.points.spend(
          userId,
          reward.pointsCost,
          `redeem:${redemption.id}`,
          tx,
        );
        await tx.voucherCode.update({
          where: { id: code.id },
          data: { status: VoucherStatus.REDEEMED },
        });
        return redemption.id;
      });
    } catch (error) {
      // Two requests with the same key raced: the loser returns the winner.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const winner = await this.findByKey(userId, key, rewardId);
        if (winner) return { redemption: winner, created: false };
      }
      throw error;
    }

    if (replayed) {
      const replay = await this.findByKey(userId, key, rewardId);
      if (replay) return { redemption: replay, created: false };
    }
    const redemption = await this.presentRedemption(redemptionId);
    return { redemption, created: true };
  }

  async myRedemptions(userId: string): Promise<RedemptionDto[]> {
    const rows = await this.prisma.redemption.findMany({
      where: { userId },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
    });
    const balance = await this.balance(userId);
    return Promise.all(
      rows.map((row) => this.presentRedemption(row.id, balance)),
    );
  }

  /** Marks codes past their expiry date; returns how many. */
  async expireCodes(now = new Date()): Promise<number> {
    const { count } = await this.prisma.voucherCode.updateMany({
      where: { status: VoucherStatus.AVAILABLE, expiresAt: { lte: now } },
      data: { status: VoucherStatus.EXPIRED },
    });
    return count;
  }

  /* ---------- Helpers ---------- */

  private async balance(userId: string): Promise<number> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { pointsBalance: true },
    });
    return user?.pointsBalance ?? 0;
  }

  private async findByKey(userId: string, key: string, rewardId: string) {
    const existing = await this.prisma.redemption.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: key } },
      select: { id: true, rewardId: true },
    });
    if (!existing) return null;
    if (existing.rewardId !== rewardId) {
      throw new ConflictException(
        'This Idempotency-Key was already used for another reward',
      );
    }
    return this.presentRedemption(existing.id);
  }

  private async presentRedemption(
    id: string,
    knownBalance?: number,
  ): Promise<RedemptionDto> {
    const row = await this.prisma.redemption.findUniqueOrThrow({
      where: { id },
      include: {
        reward: { include: rewardInclude },
        voucherCode: {
          select: { codeEncrypted: true, expiresAt: true },
        },
      },
    });
    const stock = await this.stock([row.rewardId]);
    return {
      id: row.id,
      reward: this.present(row.reward, stock.get(row.rewardId)!),
      code: this.cipher.decrypt(row.voucherCode.codeEncrypted),
      expiresAt: row.voucherCode.expiresAt ?? undefined,
      pointsSpent: row.pointsSpent,
      createdAt: row.createdAt,
      balance: knownBalance ?? (await this.balance(row.userId)),
    };
  }

  private async managedRow(id: string, scope: { brandId?: string }) {
    const row = await this.prisma.reward.findFirst({
      where: { ...scope, id },
      include: rewardInclude,
    });
    if (!row) throw new NotFoundException('Reward not found');
    return row;
  }

  private checkWindow(startsAt?: Date, endsAt?: Date) {
    if (startsAt && endsAt && endsAt <= startsAt) {
      throw new BadRequestException('endsAt must be after startsAt');
    }
  }

  /** Code counts per reward, in one query. */
  private async stock(ids: string[]): Promise<Map<string, RewardStockDto>> {
    const now = new Date();
    const map = new Map<string, RewardStockDto>(
      ids.map((id) => [
        id,
        { total: 0, available: 0, redeemed: 0, expired: 0 },
      ]),
    );
    if (ids.length === 0) return map;
    const [groups, live] = await Promise.all([
      this.prisma.voucherCode.groupBy({
        by: ['rewardId', 'status'],
        where: { rewardId: { in: ids } },
        _count: true,
      }),
      this.prisma.voucherCode.groupBy({
        by: ['rewardId'],
        where: { rewardId: { in: ids }, ...unexpired(now) },
        _count: true,
      }),
    ]);
    for (const group of groups) {
      const stock = map.get(group.rewardId)!;
      stock.total += group._count;
      if (group.status === VoucherStatus.REDEEMED)
        stock.redeemed += group._count;
      if (group.status === VoucherStatus.EXPIRED) stock.expired += group._count;
    }
    for (const group of live) {
      map.get(group.rewardId)!.available = group._count;
    }
    // Codes past their date that the job hasn't marked yet count as expired.
    for (const stock of map.values()) {
      stock.expired = stock.total - stock.redeemed - stock.available;
    }
    return map;
  }

  private present(row: RewardRow, stock: RewardStockDto): RewardDto {
    return {
      id: row.id,
      title: row.title,
      description: row.description ?? undefined,
      imageUrl: row.imageUrl ?? undefined,
      terms: row.terms ?? undefined,
      pointsCost: row.pointsCost,
      startsAt: row.startsAt ?? undefined,
      endsAt: row.endsAt ?? undefined,
      maxPerUser: row.maxPerUser,
      brand: {
        id: row.brand.id,
        name: row.brand.name,
        logoUrl: row.brand.logoUrl ?? undefined,
        websiteUrl: row.brand.websiteUrl ?? undefined,
      },
      inStock: stock.available > 0,
    };
  }

  private async presentManaged(rows: RewardRow[]): Promise<ManagedRewardDto[]> {
    const stock = await this.stock(rows.map((r) => r.id));
    return rows.map((row) => ({
      ...this.present(row, stock.get(row.id)!),
      status: row.status,
      disabledAt: row.disabledAt ?? undefined,
      disabledReason: row.disabledReason ?? undefined,
      stock: stock.get(row.id)!,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }));
  }
}
