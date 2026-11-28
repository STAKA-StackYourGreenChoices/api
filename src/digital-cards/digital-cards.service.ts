import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma';
import { isAdmin, RequestUser } from '../auth/request-user';
import { ClaimFacts, summarizeOwnership } from '../ownership/ownership-summary';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeGtin } from '../products/gtin';
import {
  presentProduct,
  presentVariant,
  productInclude,
  variantInclude,
} from '../products/product.presenter';
import { DigitalCardDto } from './dto/digital-card.dto';

const claimFactsSelect = {
  productId: true,
  method: true,
  status: true,
  rejectionReason: true,
  reviewedAt: true,
  createdAt: true,
  decidedBy: true,
  dispute: true,
} satisfies Prisma.OwnershipClaimSelect;

const cardInclude = {
  product: { include: productInclude },
  variant: { include: variantInclude },
  user: { select: { id: true, name: true } },
  shareLink: { select: { slug: true, createdAt: true, revokedAt: true } },
} satisfies Prisma.DigitalCardInclude;

type CardWithRelations = Prisma.DigitalCardGetPayload<{
  include: typeof cardInclude;
}>;

@Injectable()
export class DigitalCardsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Creates the signed-in user's card for a scanned product. Scanning the same
   * product again returns the existing card (`created: false`) instead of a
   * duplicate.
   */
  async create(
    userId: string,
    rawGtin: string,
  ): Promise<{ card: DigitalCardDto; created: boolean }> {
    const normalized = normalizeGtin(rawGtin);
    if (!normalized.ok) throw new BadRequestException(normalized.reason);

    const product = await this.findScanned(normalized.gtin);
    if (!product) {
      throw new NotFoundException(
        `No product found for GTIN ${normalized.gtin}`,
      );
    }

    const existing = await this.findExisting(userId, product.id);
    if (existing) {
      // One card per style: a second size of it returns the same card.
      if (!existing.variantId && product.variantId) {
        const updated = await this.prisma.digitalCard.update({
          where: { id: existing.id },
          data: { variantId: product.variantId },
          include: cardInclude,
        });
        return { card: await this.presentOne(updated), created: false };
      }
      return { card: await this.presentOne(existing), created: false };
    }

    try {
      const card = await this.prisma.digitalCard.create({
        data: { productId: product.id, variantId: product.variantId, userId },
        include: cardInclude,
      });
      return { card: this.present(card, []), created: true };
    } catch (error) {
      // Two scans racing each other: the loser returns the winner's card.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const winner = await this.findExisting(userId, product.id);
        if (winner) {
          return { card: await this.presentOne(winner), created: false };
        }
      }
      throw error;
    }
  }

  async findByUser(userId: string) {
    const cards = await this.prisma.digitalCard.findMany({
      where: { userId },
      include: cardInclude,
      orderBy: { createdAt: 'desc' },
    });
    // All of the user's claims in one query, grouped per product.
    const claims = await this.prisma.ownershipClaim.findMany({
      where: { userId },
      select: claimFactsSelect,
    });
    const byProduct = new Map<string, ClaimFacts[]>();
    for (const claim of claims) {
      byProduct.set(claim.productId, [
        ...(byProduct.get(claim.productId) ?? []),
        claim,
      ]);
    }
    return cards.map((card) =>
      this.present(card, byProduct.get(card.productId) ?? []),
    );
  }

  /** Owners and admins can read a card; anyone else gets a 404, not a 403, so ids can't be probed. */
  async findOne(id: string, requester: RequestUser) {
    const card = await this.prisma.digitalCard.findUnique({
      where: { id },
      include: cardInclude,
    });
    if (!card || (card.userId !== requester.id && !isAdmin(requester))) {
      throw new NotFoundException(`Digital card ${id} not found`);
    }
    return this.presentOne(card);
  }

  /** The product a scanned GTIN belongs to, and the exact variant scanned. */
  private async findScanned(
    gtin: string,
  ): Promise<{ id: string; variantId: string | null } | null> {
    const variant = await this.prisma.productVariant.findUnique({
      where: { gtin },
      select: {
        id: true,
        productId: true,
        product: { select: { hidden: true } },
      },
    });
    if (variant) {
      return variant.product.hidden
        ? null
        : { id: variant.productId, variantId: variant.id };
    }

    const product = await this.prisma.product.findFirst({
      where: { gtin, hidden: false },
      select: {
        id: true,
        variants: { where: { isPrimary: true }, select: { id: true } },
      },
    });
    return product
      ? { id: product.id, variantId: product.variants[0]?.id ?? null }
      : null;
  }

  /** Owner-only settings on a card. Anyone else gets a 404. */
  async update(
    id: string,
    requester: RequestUser,
    changes: { showInWardrobe: boolean },
  ): Promise<DigitalCardDto> {
    const card = await this.prisma.digitalCard.findUnique({
      where: { id },
      select: { userId: true },
    });
    if (!card || card.userId !== requester.id) {
      throw new NotFoundException(`Digital card ${id} not found`);
    }
    const updated = await this.prisma.digitalCard.update({
      where: { id },
      data: { showInWardrobe: changes.showInWardrobe },
      include: cardInclude,
    });
    return this.presentOne(updated);
  }

  private findExisting(userId: string, productId: string) {
    return this.prisma.digitalCard.findUnique({
      where: { userId_productId: { userId, productId } },
      include: cardInclude,
    });
  }

  private async presentOne(card: CardWithRelations): Promise<DigitalCardDto> {
    const claims = await this.prisma.ownershipClaim.findMany({
      where: { userId: card.userId, productId: card.productId },
      select: claimFactsSelect,
    });
    return this.present(card, claims);
  }

  private present(
    card: CardWithRelations,
    claims: ClaimFacts[],
  ): DigitalCardDto {
    return {
      id: card.id,
      createdAt: card.createdAt,
      user: { id: card.user.id, name: card.user.name },
      product: presentProduct(card.product),
      variant: card.variant ? presentVariant(card.variant) : undefined,
      ownership: {
        ...summarizeOwnership(claims, card.ownershipVerifiedAt),
        brandName: card.product.brand.name,
      },
      showInWardrobe: card.showInWardrobe,
      share:
        card.shareLink && !card.shareLink.revokedAt
          ? { slug: card.shareLink.slug, createdAt: card.shareLink.createdAt }
          : undefined,
    };
  }
}
