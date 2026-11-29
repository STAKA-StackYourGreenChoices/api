import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ClaimDecidedBy,
  ClaimMethod,
  ClaimStatus,
  OrderStatus,
} from '../../generated/prisma';
import { AuditService } from '../audit/audit.service';
import { isAdmin, RequestUser } from '../auth/request-user';
import { PointsService } from '../points/points.service';
import { PrismaService } from '../prisma/prisma.service';
import { ReceiptAnalysisService } from '../receipt-analysis/receipt-analysis.service';
import { OwnershipDto } from './dto/ownership.dto';
import { MAX_RECEIPT_ATTEMPTS, summarizeOwnership } from './ownership-summary';
import { ReceiptStorageService } from './receipt-storage.service';

/** Who may open a claim's receipt. */
export type ReceiptAccess =
  { kind: 'requester'; user: RequestUser } | { kind: 'brand'; brandId: string };

export const claimFactsSelect = {
  method: true,
  status: true,
  rejectionReason: true,
  reviewedAt: true,
  createdAt: true,
  decidedBy: true,
  dispute: true,
} as const;

/** The shopper's side of proving ownership. Reviews live in ClaimReviewService. */
@Injectable()
export class OwnershipService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly receipts: ReceiptStorageService,
    private readonly points: PointsService,
    private readonly audit: AuditService,
    private readonly analysis: ReceiptAnalysisService,
  ) {}

  async ownershipForCard(
    cardId: string,
    user: RequestUser,
  ): Promise<OwnershipDto> {
    const card = await this.ownCard(cardId, user);
    return this.summary(card, card.ownershipVerifiedAt);
  }

  /**
   * Verifies instantly when one of the shopper's own PAID orders contains any
   * of the product's codes: a variant SKU or another shop's code for one.
   * A miss creates no claim and uses up no receipt attempts.
   */
  async claimByOrder(cardId: string, user: RequestUser): Promise<OwnershipDto> {
    const card = await this.ownCard(cardId, user);
    if (card.ownershipVerifiedAt) {
      return this.summary(card, card.ownershipVerifiedAt);
    }

    const codes = await this.orderCodes(card.productId, card.product.sku);
    const order = await this.prisma.order.findFirst({
      where: {
        userId: card.userId,
        status: OrderStatus.PAID,
        items: { some: { sku: { in: codes, mode: 'insensitive' } } },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (!order) {
      throw new NotFoundException(
        "We couldn't find a paid order on your account that includes this product",
      );
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.ownershipClaim.create({
        data: {
          userId: card.userId,
          productId: card.productId,
          brandId: card.product.brandId,
          method: ClaimMethod.ORDER_MATCH,
          status: ClaimStatus.APPROVED,
          decidedBy: ClaimDecidedBy.SYSTEM,
          orderId: order.id,
          reviewedAt: now,
        },
      });
      // A receipt still waiting for review is no longer needed.
      await tx.ownershipClaim.updateMany({
        where: {
          userId: card.userId,
          productId: card.productId,
          status: ClaimStatus.PENDING,
        },
        data: {
          status: ClaimStatus.REJECTED,
          decidedBy: ClaimDecidedBy.SYSTEM,
          rejectionReason: 'Not needed: verified by a matching order',
          reviewedAt: now,
        },
      });
      await tx.digitalCard.update({
        where: { id: card.id },
        data: { ownershipVerifiedAt: now },
      });
    });
    await this.points.pieceVerified(card.userId, card.productId);
    return this.summary(card, now);
  }

  /**
   * Stores a receipt for the brand to review. One may be under review at a
   * time, and a shopper gets MAX_RECEIPT_ATTEMPTS uploads per product in
   * total. While the brand has no active team the claim simply waits.
   */
  async claimByReceipt(
    cardId: string,
    user: RequestUser,
    file: Buffer,
  ): Promise<OwnershipDto> {
    const card = await this.ownCard(cardId, user);
    const stored = await this.receipts.save(file);

    let claimId: string;
    try {
      claimId = await this.prisma.$transaction(async (tx) => {
        // Serialize uploads with deletion so no receipt escapes its cleanup job.
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${card.userId} FOR NO KEY UPDATE`;
        const owner = await tx.user.findFirst({
          where: { id: card.userId, deletedAt: null, status: 'ACTIVE' },
          select: { id: true },
        });
        if (!owner) throw new ForbiddenException('Account is unavailable');
        // Lock the card row so two uploads can't both pass the checks below.
        await tx.$queryRaw`SELECT id FROM "DigitalCard" WHERE id = ${card.id} FOR UPDATE`;
        const fresh = await tx.digitalCard.findUniqueOrThrow({
          where: { id: card.id },
          select: { ownershipVerifiedAt: true },
        });
        const claims = await tx.ownershipClaim.findMany({
          where: { userId: card.userId, productId: card.productId },
          select: { method: true, status: true },
        });

        if (
          fresh.ownershipVerifiedAt ||
          claims.some((c) => c.status === ClaimStatus.APPROVED)
        ) {
          throw new ConflictException('You already own this piece on record');
        }
        if (claims.some((c) => c.status === ClaimStatus.PENDING)) {
          throw new ConflictException(
            'A receipt for this piece is already waiting for review',
          );
        }
        const used = claims.filter(
          (c) => c.method === ClaimMethod.RECEIPT,
        ).length;
        if (used >= MAX_RECEIPT_ATTEMPTS) {
          throw new ForbiddenException(
            `All ${MAX_RECEIPT_ATTEMPTS} receipt uploads for this piece have been used`,
          );
        }

        const claim = await tx.ownershipClaim.create({
          data: {
            userId: card.userId,
            productId: card.productId,
            brandId: card.product.brandId,
            method: ClaimMethod.RECEIPT,
            receiptPath: stored.path,
            receiptMimeType: stored.mimeType,
          },
          select: { id: true },
        });
        await this.analysis.createPending(tx, claim.id, file);
        return claim.id;
      });
    } catch (error) {
      try {
        await this.receipts.remove(stored.path);
      } catch {
        await this.prisma.accountDeletionTask.create({
          data: { receiptPaths: [stored.path] },
        });
      }
      throw error;
    }

    this.analysis.enqueue(claimId);
    // Brand teams hear about new claims from the hourly batch in NotificationsService.
    return this.summary(card, null);
  }

  /**
   * Asks STAKA to look again at the brand's latest rejection. Allowed once
   * per rejected claim, and only for a brand's decision.
   */
  async dispute(
    cardId: string,
    user: RequestUser,
    message: string,
  ): Promise<OwnershipDto> {
    const card = await this.ownCard(cardId, user);
    const latest = await this.prisma.ownershipClaim.findFirst({
      where: { userId: card.userId, productId: card.productId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true, decidedBy: true, dispute: true },
    });
    if (
      !latest ||
      latest.status !== ClaimStatus.REJECTED ||
      latest.decidedBy !== ClaimDecidedBy.BRAND
    ) {
      throw new ConflictException(
        "Only a brand's rejection of your latest receipt can be sent to STAKA",
      );
    }
    if (latest.dispute) {
      throw new ConflictException('You already asked STAKA to look at this');
    }

    const dispute = await this.prisma.claimDispute.create({
      data: {
        claimId: latest.id,
        userId: card.userId,
        reason: message.trim(),
      },
    });
    await this.audit.record({
      actorId: user.id,
      action: 'claim.dispute',
      entityType: 'ClaimDispute',
      entityId: dispute.id,
      brandId: card.product.brandId,
      metadata: { claimId: latest.id },
    });
    return this.summary(card, card.ownershipVerifiedAt);
  }

  /** The receipt file, for its uploader, an admin, or the claim's brand. */
  async receiptFile(claimId: string, access: ReceiptAccess) {
    const claim = await this.receiptClaim(claimId, access);
    const file = await this.receipts.open(claim.receiptPath);
    return {
      ...file,
      mimeType: claim.receiptMimeType ?? 'application/octet-stream',
    };
  }

  /** A short-lived signed link to the receipt, with the same access rules. */
  async receiptLink(claimId: string, access: ReceiptAccess) {
    const claim = await this.receiptClaim(claimId, access);
    return this.receipts.link(
      claim.receiptPath,
      claim.receiptMimeType ?? 'application/octet-stream',
    );
  }

  private async receiptClaim(claimId: string, access: ReceiptAccess) {
    const claim = await this.prisma.ownershipClaim.findUnique({
      where: { id: claimId },
      select: {
        userId: true,
        brandId: true,
        receiptPath: true,
        receiptMimeType: true,
      },
    });
    const allowed =
      access.kind === 'brand'
        ? claim?.brandId === access.brandId
        : claim?.userId === access.user.id || isAdmin(access.user);
    if (!claim || !claim.receiptPath || !allowed) {
      throw new NotFoundException('Receipt not found');
    }
    return { ...claim, receiptPath: claim.receiptPath };
  }

  /** The signed-in shopper's own card; anyone else's is a 404 so ids can't be probed. */
  private async ownCard(cardId: string, user: RequestUser) {
    const card = await this.prisma.digitalCard.findUnique({
      where: { id: cardId },
      select: {
        id: true,
        userId: true,
        productId: true,
        ownershipVerifiedAt: true,
        product: {
          select: {
            sku: true,
            name: true,
            brandId: true,
            brand: { select: { name: true } },
          },
        },
      },
    });
    if (!card || card.userId !== user.id) {
      throw new NotFoundException(`Digital card ${cardId} not found`);
    }
    return card;
  }

  /** Every code an order line could use for this product. */
  private async orderCodes(productId: string, productSku: string) {
    const variants = await this.prisma.productVariant.findMany({
      where: { productId },
      select: { sku: true, aliases: { select: { code: true } } },
    });
    return [
      ...new Set([
        productSku,
        ...variants.flatMap((v) => [v.sku, ...v.aliases.map((a) => a.code)]),
      ]),
    ];
  }

  private async summary(
    card: {
      userId: string;
      productId: string;
      product: { brand: { name: string } };
    },
    verifiedAt: Date | null,
  ): Promise<OwnershipDto> {
    const claims = await this.prisma.ownershipClaim.findMany({
      where: { userId: card.userId, productId: card.productId },
      select: claimFactsSelect,
    });
    return {
      ...summarizeOwnership(claims, verifiedAt),
      brandName: card.product.brand.name,
    };
  }
}
