import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ClaimDecidedBy,
  ClaimMethod,
  ClaimStatus,
  ClaimDisputeStatus,
  Prisma,
} from '../../generated/prisma';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PointsService } from '../points/points.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  claimInclude,
  ClaimRow,
  numberReceipts,
  presentAnalysis,
  presentClaim,
} from './claim.presenter';
import {
  BrandClaimQueryDto,
  ClaimDecision,
  ClaimDetailDto,
  ClaimPageDto,
  ClaimQueryDto,
  ClaimSort,
  DisputeDto,
  DisputeOutcome,
  DisputePageDto,
  DisputeQueryDto,
} from './dto/ownership.dto';
import { presentDispute } from './ownership-summary';

/** Whose queue a request is looking at. */
export type ReviewScope =
  { kind: 'brand'; brandId: string } | { kind: 'admin' };

interface Decision {
  status: 'APPROVED' | 'REJECTED';
  decidedBy: ClaimDecidedBy;
  reviewerId: string;
  reason?: string;
}

const MIN_REASON = 3;

/** Highest automatic-check score first; claims without one last. */
const BY_SCORE: Prisma.OwnershipClaimOrderByWithRelationInput[] = [
  { analysis: { score: { sort: 'desc', nulls: 'last' } } },
  { createdAt: 'asc' },
];

/**
 * Reviewing proofs of purchase. Brands decide claims for their own products;
 * STAKA admins can read every claim, resolve disputes and override any
 * decision. Every decision is audited, and the shopper is told.
 */
@Injectable()
export class ClaimReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly points: PointsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  /* ---------- Queues ---------- */

  /** A brand's queue: pending first (oldest first), then decided ones. */
  async listForBrand(
    brandId: string,
    query: BrandClaimQueryDto,
  ): Promise<ClaimPageDto> {
    const where: Prisma.OwnershipClaimWhereInput = {
      brandId,
      method: ClaimMethod.RECEIPT,
      ...(query.status ? { status: query.status } : {}),
    };
    return this.page(
      where,
      query.sort === ClaimSort.SCORE
        ? [{ status: 'asc' }, ...BY_SCORE]
        : // Enum order is PENDING, APPROVED, REJECTED.
          [{ status: 'asc' }, { createdAt: 'asc' }],
      query,
      true,
    );
  }

  /** The admin list (read-only). */
  async listForAdmin(query: ClaimQueryDto): Promise<ClaimPageDto> {
    const where: Prisma.OwnershipClaimWhereInput = {
      status: query.status,
      ...(query.brandId ? { brandId: query.brandId } : {}),
    };
    return this.page(
      where,
      query.sort === ClaimSort.SCORE
        ? BY_SCORE
        : { createdAt: query.status === ClaimStatus.PENDING ? 'asc' : 'desc' },
      query,
      false,
    );
  }

  async detail(id: string, scope: ReviewScope): Promise<ClaimDetailDto> {
    const claim = await this.prisma.ownershipClaim.findUnique({
      where: { id },
      include: claimInclude,
    });
    if (!claim || !this.inScope(claim, scope)) {
      throw new NotFoundException(`Claim ${id} not found`);
    }

    const history = await this.prisma.ownershipClaim.findMany({
      where: {
        userId: claim.userId,
        productId: claim.productId,
        ...(scope.kind === 'brand' ? { brandId: scope.brandId } : {}),
      },
      include: claimInclude,
      orderBy: { createdAt: 'asc' },
    });
    const attempts = numberReceipts(history);
    const variant = await this.cardVariant(claim.userId, claim.productId);
    const forBrand = scope.kind === 'brand';
    return {
      ...presentClaim(claim, {
        receiptAttempt: attempts.get(claim.id),
        variant,
        forBrand,
      }),
      analysis: claim.analysis
        ? presentAnalysis(claim.analysis, forBrand)
        : undefined,
      history: history.map((row) =>
        presentClaim(row, {
          receiptAttempt: attempts.get(row.id),
          variant,
          forBrand,
        }),
      ),
    };
  }

  /* ---------- Brand decisions ---------- */

  async brandDecide(
    brandId: string,
    id: string,
    reviewerId: string,
    decision: ClaimDecision,
    reason?: string,
  ): Promise<ClaimDetailDto> {
    const trimmed = this.reasonFor(decision, reason);
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.ownershipClaim.updateMany({
        where: { id, brandId, status: ClaimStatus.PENDING },
        data: this.decisionData({
          status: decision === ClaimDecision.APPROVE ? 'APPROVED' : 'REJECTED',
          decidedBy: ClaimDecidedBy.BRAND,
          reviewerId,
          reason: trimmed,
        }),
      });
      if (updated.count === 0) {
        const claim = await tx.ownershipClaim.findFirst({
          where: { id, brandId },
          select: { status: true },
        });
        if (!claim) throw new NotFoundException(`Claim ${id} not found`);
        throw new ConflictException(
          `This claim was already ${claim.status.toLowerCase()}`,
        );
      }
      if (decision === ClaimDecision.APPROVE) {
        await this.verifyCard(tx, id);
      }
    });

    await this.afterDecision(id, {
      decision,
      actorId: reviewerId,
      decidedBy: ClaimDecidedBy.BRAND,
      reason: trimmed,
    });
    return this.detail(id, { kind: 'brand', brandId });
  }

  /* ---------- STAKA overrides ---------- */

  /**
   * Sets any claim's outcome, whatever its state. Approving verifies the
   * card (and closes an open dispute as overturned); rejecting an approved
   * claim un-verifies the card, stops its public link and reverses points.
   */
  async override(
    id: string,
    adminId: string,
    decision: ClaimDecision,
    reason: string,
  ): Promise<ClaimDetailDto> {
    const trimmed = this.reasonFor(ClaimDecision.REJECT, reason);
    const target =
      decision === ClaimDecision.APPROVE
        ? ClaimStatus.APPROVED
        : ClaimStatus.REJECTED;

    await this.prisma.$transaction(async (tx) => {
      const claim = await tx.ownershipClaim.findUnique({
        where: { id },
        select: { status: true, userId: true, productId: true },
      });
      if (!claim) throw new NotFoundException(`Claim ${id} not found`);
      if (claim.status === target) {
        throw new ConflictException(
          `This claim is already ${target.toLowerCase()}`,
        );
      }

      await tx.ownershipClaim.update({
        where: { id },
        data: this.decisionData({
          status: target,
          decidedBy: ClaimDecidedBy.ADMIN,
          reviewerId: adminId,
          reason: decision === ClaimDecision.REJECT ? trimmed : undefined,
        }),
      });
      if (decision === ClaimDecision.APPROVE) {
        await this.verifyCard(tx, id);
        await tx.claimDispute.updateMany({
          where: { claimId: id, status: ClaimDisputeStatus.OPEN },
          data: {
            status: ClaimDisputeStatus.OVERTURNED,
            resolutionReason: trimmed,
            resolvedById: adminId,
            resolvedAt: new Date(),
          },
        });
      } else if (claim.status === ClaimStatus.APPROVED) {
        await this.unverifyIfNoProof(tx, claim.userId, claim.productId);
      }
    });

    await this.afterDecision(id, {
      decision,
      actorId: adminId,
      decidedBy: ClaimDecidedBy.ADMIN,
      reason: trimmed,
      override: true,
    });
    return this.detail(id, { kind: 'admin' });
  }

  /* ---------- Disputes ---------- */

  async listDisputes(query: DisputeQueryDto): Promise<DisputePageDto> {
    const where: Prisma.ClaimDisputeWhereInput = { status: query.status };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.claimDispute.findMany({
        where,
        include: {
          claim: { include: claimInclude },
          resolvedBy: { select: { name: true } },
        },
        orderBy: {
          createdAt: query.status === ClaimDisputeStatus.OPEN ? 'asc' : 'desc',
        },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.claimDispute.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        ...presentDispute(row),
        resolvedByName: row.resolvedBy?.name,
        claim: presentClaim(row.claim),
      })),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async disputeDetail(id: string): Promise<DisputeDto> {
    const row = await this.prisma.claimDispute.findUnique({
      where: { id },
      include: {
        claim: { include: claimInclude },
        resolvedBy: { select: { name: true } },
      },
    });
    if (!row) throw new NotFoundException(`Dispute ${id} not found`);
    const variant = await this.cardVariant(
      row.claim.userId,
      row.claim.productId,
    );
    return {
      ...presentDispute(row),
      resolvedByName: row.resolvedBy?.name,
      claim: presentClaim(row.claim, { variant }),
    };
  }

  /** Upholds the brand's rejection, or overturns it and verifies the piece. */
  async resolveDispute(
    id: string,
    adminId: string,
    outcome: DisputeOutcome,
    note: string,
  ): Promise<DisputeDto> {
    const trimmed = this.reasonFor(ClaimDecision.REJECT, note);
    const dispute = await this.prisma.claimDispute.findUnique({
      where: { id },
      select: { status: true, claimId: true },
    });
    if (!dispute) throw new NotFoundException(`Dispute ${id} not found`);
    if (dispute.status !== ClaimDisputeStatus.OPEN) {
      throw new ConflictException(
        `This dispute was already ${dispute.status.toLowerCase()}`,
      );
    }

    const overturn = outcome === DisputeOutcome.OVERTURN;
    await this.prisma.$transaction(async (tx) => {
      const closed = await tx.claimDispute.updateMany({
        where: { id, status: ClaimDisputeStatus.OPEN },
        data: {
          status: overturn
            ? ClaimDisputeStatus.OVERTURNED
            : ClaimDisputeStatus.UPHELD,
          resolutionReason: trimmed,
          resolvedById: adminId,
          resolvedAt: new Date(),
        },
      });
      if (closed.count === 0) {
        throw new ConflictException('This dispute was already resolved');
      }
      if (overturn) {
        await tx.ownershipClaim.update({
          where: { id: dispute.claimId },
          data: this.decisionData({
            status: 'APPROVED',
            decidedBy: ClaimDecidedBy.ADMIN,
            reviewerId: adminId,
          }),
        });
        await this.verifyCard(tx, dispute.claimId);
      }
    });

    if (overturn) {
      await this.afterDecision(dispute.claimId, {
        decision: ClaimDecision.APPROVE,
        actorId: adminId,
        decidedBy: ClaimDecidedBy.ADMIN,
        reason: trimmed,
        override: true,
      });
    } else {
      const claim = await this.prisma.ownershipClaim.findUniqueOrThrow({
        where: { id: dispute.claimId },
        select: {
          userId: true,
          brandId: true,
          product: { select: { name: true } },
        },
      });
      await this.notifications.enqueue(
        claim.userId,
        'DISPUTE_RESOLVED',
        'STAKA looked at your receipt again',
        `We agree with the brand's decision on ${claim.product.name}. ${trimmed}`,
        `dispute:${id}:upheld`,
      );
    }
    await this.audit.record({
      actorId: adminId,
      action: overturn ? 'dispute.overturn' : 'dispute.uphold',
      entityType: 'ClaimDispute',
      entityId: id,
      metadata: { claimId: dispute.claimId, note: trimmed },
    });
    return this.disputeDetail(id);
  }

  /* ---------- Helpers ---------- */

  private async page(
    where: Prisma.OwnershipClaimWhereInput,
    orderBy:
      | Prisma.OwnershipClaimOrderByWithRelationInput
      | Prisma.OwnershipClaimOrderByWithRelationInput[],
    query: { page: number; limit: number },
    forBrand: boolean,
  ): Promise<ClaimPageDto> {
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.ownershipClaim.findMany({
        where,
        include: claimInclude,
        orderBy,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.ownershipClaim.count({ where }),
    ]);

    const attempts = await this.receiptAttemptNumbers(rows);
    const variants = await this.cardVariants(rows);
    return {
      items: rows.map((row) =>
        presentClaim(row, {
          receiptAttempt: attempts.get(row.id),
          variant: variants.get(`${row.userId}:${row.productId}`),
          forBrand,
        }),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  private inScope(claim: { brandId: string | null }, scope: ReviewScope) {
    return scope.kind === 'admin' || claim.brandId === scope.brandId;
  }

  /** Rejections need a reason the shopper can act on. */
  private reasonFor(decision: ClaimDecision, reason?: string) {
    const trimmed = reason?.trim();
    if (decision === ClaimDecision.REJECT) {
      if (!trimmed || trimmed.length < MIN_REASON) {
        throw new BadRequestException(
          'Give the shopper a reason they can act on',
        );
      }
    }
    return trimmed || undefined;
  }

  private decisionData(decision: Decision) {
    return {
      status: decision.status,
      decidedBy: decision.decidedBy,
      reviewedById: decision.reviewerId,
      reviewedAt: new Date(),
      rejectionReason:
        decision.status === 'REJECTED' ? (decision.reason ?? null) : null,
    };
  }

  private async verifyCard(tx: Prisma.TransactionClient, claimId: string) {
    const claim = await tx.ownershipClaim.findUniqueOrThrow({
      where: { id: claimId },
      select: { userId: true, productId: true },
    });
    await tx.digitalCard.updateMany({
      where: {
        userId: claim.userId,
        productId: claim.productId,
        ownershipVerifiedAt: null,
      },
      data: { ownershipVerifiedAt: new Date() },
    });
  }

  /** After an approval is overruled: no proof left means not verified. */
  private async unverifyIfNoProof(
    tx: Prisma.TransactionClient,
    userId: string,
    productId: string,
  ) {
    const stillApproved = await tx.ownershipClaim.count({
      where: { userId, productId, status: ClaimStatus.APPROVED },
    });
    if (stillApproved > 0) return;
    const cards = await tx.digitalCard.findMany({
      where: { userId, productId },
      select: { id: true },
    });
    await tx.digitalCard.updateMany({
      where: { userId, productId },
      data: { ownershipVerifiedAt: null },
    });
    await tx.shareLink.updateMany({
      where: { cardId: { in: cards.map((c) => c.id) }, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Points, notification, event and audit entry for a decision. */
  private async afterDecision(
    claimId: string,
    info: {
      decision: ClaimDecision;
      actorId: string;
      decidedBy: ClaimDecidedBy;
      reason?: string;
      override?: boolean;
    },
  ) {
    const claim = await this.prisma.ownershipClaim.findUniqueOrThrow({
      where: { id: claimId },
      select: {
        userId: true,
        productId: true,
        brandId: true,
        product: { select: { name: true, brand: { select: { name: true } } } },
      },
    });
    const card = await this.prisma.digitalCard.findFirst({
      where: { userId: claim.userId, productId: claim.productId },
      select: { id: true },
    });
    const approved = info.decision === ClaimDecision.APPROVE;
    if (approved) {
      await this.points.pieceVerified(claim.userId, claim.productId);
    } else if (info.override && card) {
      // Overruling an approval takes back the points it earned.
      const entry = await this.prisma.pointsEntry.findUnique({
        where: { actionKey: `earn:${claim.userId}:PIECE_VERIFIED:${card.id}` },
        select: { id: true, reversedAt: true },
      });
      if (entry && !entry.reversedAt) {
        await this.points.reverse(entry.id, info.reason ?? 'Claim overruled');
      }
    }

    const by =
      info.decidedBy === ClaimDecidedBy.BRAND
        ? claim.product.brand.name
        : 'STAKA';
    await this.notifications.enqueue(
      claim.userId,
      approved ? 'CLAIM_APPROVED' : 'CLAIM_REJECTED',
      approved
        ? `${by} approved your receipt`
        : `${by} couldn't accept your receipt`,
      approved
        ? `${claim.product.name} is now verified as yours.`
        : `${claim.product.name}: ${info.reason ?? 'see the reason in the app'}`,
      `claim:${claimId}:${approved ? 'approved' : 'rejected'}:${info.decidedBy}`,
    );
    await this.audit.record({
      actorId: info.actorId,
      action: `claim.${info.override ? 'override.' : ''}${approved ? 'approve' : 'reject'}`,
      entityType: 'OwnershipClaim',
      entityId: claimId,
      brandId: claim.brandId ?? undefined,
      metadata: info.reason ? { reason: info.reason } : undefined,
    });
  }

  private async receiptAttemptNumbers(rows: ClaimRow[]) {
    const pairs = rows
      .filter((row) => row.method === ClaimMethod.RECEIPT)
      .map((row) => ({ userId: row.userId, productId: row.productId }));
    if (pairs.length === 0) return new Map<string, number>();
    const related = await this.prisma.ownershipClaim.findMany({
      where: { method: ClaimMethod.RECEIPT, OR: pairs },
      select: {
        id: true,
        userId: true,
        productId: true,
        method: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });
    return numberReceipts(related);
  }

  private async cardVariant(userId: string, productId: string) {
    const card = await this.prisma.digitalCard.findUnique({
      where: { userId_productId: { userId, productId } },
      select: { variant: { select: { size: true, colour: true } } },
    });
    return card?.variant ?? null;
  }

  private async cardVariants(rows: ClaimRow[]) {
    const map = new Map<
      string,
      { size: string | null; colour: string | null }
    >();
    if (rows.length === 0) return map;
    const cards = await this.prisma.digitalCard.findMany({
      where: {
        OR: rows.map((r) => ({ userId: r.userId, productId: r.productId })),
      },
      select: {
        userId: true,
        productId: true,
        variant: { select: { size: true, colour: true } },
      },
    });
    for (const card of cards) {
      if (card.variant)
        map.set(`${card.userId}:${card.productId}`, card.variant);
    }
    return map;
  }
}
