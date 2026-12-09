import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ClaimStatus } from '../../generated/prisma';
import { PointsService } from '../points/points.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  presentProduct,
  presentVariant,
  productInclude,
  variantInclude,
} from '../products/product.presenter';
import { firstName } from './share-channels';
import { newSlug } from './sharing.service';
import {
  PublicWardrobeDto,
  WardrobeShareDto,
  WardrobeShareStatusDto,
} from './wardrobe.dto';

/** Pieces that may appear publicly: verified, shown, and not hidden by STAKA. */
const visibleWhere = (userId: string) => ({
  userId,
  ownershipVerifiedAt: { not: null },
  showInWardrobe: true,
  product: { hidden: false },
});

/**
 * One public link for a shopper's whole wardrobe. Only verified pieces the
 * owner chose to show are listed, so everything on it is proven owned.
 */
@Injectable()
export class WardrobeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly points: PointsService,
  ) {}

  async status(userId: string): Promise<WardrobeShareStatusDto> {
    const [share, verifiedPieces, visiblePieces] = await Promise.all([
      this.prisma.wardrobeShare.findUnique({ where: { userId } }),
      this.prisma.digitalCard.count({
        where: { userId, ownershipVerifiedAt: { not: null } },
      }),
      this.prisma.digitalCard.count({ where: visibleWhere(userId) }),
    ]);
    return {
      share:
        share && !share.revokedAt
          ? { slug: share.slug, createdAt: share.createdAt }
          : undefined,
      canShare: verifiedPieces > 0,
      verifiedPieces,
      visiblePieces,
    };
  }

  /** Returns the live link, creating one (or a fresh slug after a stop). */
  async share(userId: string): Promise<WardrobeShareDto> {
    const verified = await this.prisma.digitalCard.count({
      where: { userId, ownershipVerifiedAt: { not: null } },
    });
    if (verified === 0) {
      throw new ForbiddenException(
        'Verify at least one piece before sharing your wardrobe',
      );
    }

    const current = await this.prisma.wardrobeShare.findUnique({
      where: { userId },
    });
    if (current && !current.revokedAt) {
      return { slug: current.slug, createdAt: current.createdAt };
    }

    const link = await this.prisma.wardrobeShare.upsert({
      where: { userId },
      create: { userId, slug: newSlug() },
      update: { slug: newSlug(), revokedAt: null, createdAt: new Date() },
    });
    await this.points.wardrobeShared(userId, link.id);
    return { slug: link.slug, createdAt: link.createdAt };
  }

  /** Stops sharing. The slug stays dead even if the user shares again. */
  async stop(userId: string): Promise<void> {
    await this.prisma.wardrobeShare.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async publicWardrobe(slug: string): Promise<PublicWardrobeDto> {
    const share = await this.prisma.wardrobeShare.findUnique({
      where: { slug },
      include: { user: { select: { name: true, deletedAt: true } } },
    });
    if (!share || share.revokedAt || share.user.deletedAt) {
      throw new NotFoundException("This wardrobe isn't shared any more");
    }

    const cards = await this.prisma.digitalCard.findMany({
      where: visibleWhere(share.userId),
      include: {
        product: { include: productInclude },
        variant: { include: variantInclude },
        shareLink: { select: { slug: true, revokedAt: true } },
      },
      orderBy: { ownershipVerifiedAt: 'desc' },
    });
    const approved = await this.prisma.ownershipClaim.findMany({
      where: {
        userId: share.userId,
        status: ClaimStatus.APPROVED,
        productId: { in: cards.map((c) => c.productId) },
      },
      select: { productId: true, method: true },
    });
    const method = new Map(approved.map((c) => [c.productId, c.method]));

    return {
      slug: share.slug,
      ownerFirstName: firstName(share.user.name),
      sharingSince: share.createdAt,
      totals: {
        pieces: cards.length,
        brands: new Set(cards.map((c) => c.product.brandId)).size,
        verifiedFigures: cards.filter(
          (c) => c.product.sustainabilityInfo?.verified,
        ).length,
      },
      pieces: cards.map((card) => ({
        product: presentProduct(card.product),
        variant: card.variant ? presentVariant(card.variant) : undefined,
        verifiedAt: card.ownershipVerifiedAt!,
        verifiedBy: method.get(card.productId),
        tagSlug:
          card.shareLink && !card.shareLink.revokedAt
            ? card.shareLink.slug
            : undefined,
        brandUrl: card.product.brand.websiteUrl ?? undefined,
      })),
    };
  }
}
