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
            brandId: true,
            decidedBy: true,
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
        const brandMemberships = await tx.brandMember.findMany({
          where: { userId },
          select: {
            id: true,
            role: true,
            createdAt: true,
            brand: {
              select: { id: true, name: true, status: true, websiteUrl: true },
            },
          },
          orderBy: { brandId: 'asc' },
        });
        const brandInvites = await tx.brandInvite.findMany({
          where: {
            OR: [
              { invitedById: userId },
              { acceptedById: userId },
              ...(profile.email && profile.emailVerified
                ? [
                    {
                      email: {
                        equals: profile.email,
                        mode: 'insensitive' as const,
                      },
                    },
                  ]
                : []),
              ...(profile.phone && profile.phoneVerified
                ? [{ phone: profile.phone }]
                : []),
            ],
          },
          // Invitation bearer hashes and other people's contact details are excluded.
          select: {
            id: true,
            brandId: true,
            role: true,
            createdAt: true,
            expiresAt: true,
            acceptedAt: true,
            revokedAt: true,
          },
          orderBy: { createdAt: 'asc' },
        });
        const brandContacts = await tx.brand.findMany({
          where: { members: { some: { userId, role: 'OWNER' } } },
          select: {
            id: true,
            contactName: true,
            contactEmail: true,
            contactPhone: true,
            reviewReason: true,
            reviewedAt: true,
          },
          orderBy: { id: 'asc' },
        });
        const claimDisputes = await tx.claimDispute.findMany({
          where: { userId },
          select: {
            id: true,
            claimId: true,
            reason: true,
            status: true,
            resolutionReason: true,
            resolvedAt: true,
            createdAt: true,
            updatedAt: true,
          },
          orderBy: { createdAt: 'asc' },
        });
        const auditLogs = await tx.auditLog.findMany({
          where: { actorId: userId },
          select: {
            id: true,
            brandId: true,
            action: true,
            entityType: true,
            entityId: true,
            createdAt: true,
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
          brandMemberships,
          brandInvites,
          brandContacts,
          claimDisputes,
          auditLogs,
          points: await tx.pointsEntry.findMany({
            where: { userId },
            select: {
              id: true,
              brandId: true,
              ruleKey: true,
              amount: true,
              remaining: true,
              reason: true,
              expiresAt: true,
              reversedAt: true,
              createdAt: true,
            },
          }),
          pointsBalance: (
            await tx.user.findUniqueOrThrow({
              where: { id: userId },
              select: { pointsBalance: true },
            })
          ).pointsBalance,
          notifications: await tx.notification.findMany({
            where: { userId },
            select: {
              id: true,
              kind: true,
              title: true,
              body: true,
              readAt: true,
              createdAt: true,
            },
          }),
          devices: await tx.deviceToken.findMany({
            where: { userId },
            select: {
              id: true,
              platform: true,
              createdAt: true,
              updatedAt: true,
            },
          }),
          notificationSettings: (await tx.notificationSettings.findUnique({
            where: { userId },
            select: { email: true, push: true, brandClaims: true },
          })) ?? { email: true, push: true, brandClaims: true },
          events: await tx.event.findMany({
            where: { userId },
            select: {
              id: true,
              type: true,
              channel: true,
              cardId: true,
              brandId: true,
              createdAt: true,
            },
            orderBy: { createdAt: 'asc' },
          }),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
