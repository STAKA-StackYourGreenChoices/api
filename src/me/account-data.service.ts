import { Injectable, UnauthorizedException } from '@nestjs/common';
import { Prisma, Status } from '../../generated/prisma';
import { safeUserSelect } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class AccountDataService {
  constructor(private readonly prisma: PrismaService) {}

  export(userId: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const profile = await tx.user.findFirst({
          where: { id: userId, deletedAt: null, status: Status.ACTIVE },
          select: safeUserSelect,
        });
        if (!profile) throw new UnauthorizedException();
        const cards = await tx.digitalCard.findMany({
          where: { userId },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            productId: true,
            variantId: true,
            createdAt: true,
            ownershipVerifiedAt: true,
            product: {
              select: {
                name: true,
                gtin: true,
                sku: true,
                category: true,
                styleCode: true,
                brand: { select: { id: true, name: true } },
              },
            },
            variant: {
              select: {
                id: true,
                gtin: true,
                sku: true,
                size: true,
                colour: true,
              },
            },
          },
        });
        const claims = await tx.ownershipClaim.findMany({
          where: { userId },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            productId: true,
            orderId: true,
            method: true,
            status: true,
            rejectionReason: true,
            reviewedAt: true,
            createdAt: true,
          },
        });
        const shares = await tx.shareLink.findMany({
          where: { card: { userId } },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            cardId: true,
            slug: true,
            createdAt: true,
            revokedAt: true,
          },
        });
        const orders = await tx.order.findMany({
          where: { userId },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            subtotal: true,
            discount: true,
            status: true,
            createdAt: true,
            items: {
              select: { id: true, sku: true, quantity: true, unitPrice: true },
            },
          },
        });
        const otpChallenges = await tx.otpChallenge.findMany({
          where: {
            OR: [
              { userId },
              ...(profile.phone
                ? [{ phone: profile.phone, purpose: 'SIGN_IN' as const }]
                : []),
            ],
          },
          select: {
            id: true,
            phone: true,
            purpose: true,
            attempts: true,
            createdAt: true,
            expiresAt: true,
            consumedAt: true,
          },
          orderBy: { createdAt: 'asc' },
        });
        return {
          schemaVersion: 1,
          exportedAt: new Date(),
          profile,
          cards,
          claims,
          shares,
          orders,
          otpChallenges,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
