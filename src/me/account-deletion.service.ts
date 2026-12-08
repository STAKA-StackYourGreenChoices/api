import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { OtpPurpose, Prisma, Status, User } from '../../generated/prisma';
import { OtpService } from '../otp/otp.service';
import { PrismaService } from '../prisma/prisma.service';
import { DeleteAccountDto } from './delete-account.dto';

@Injectable()
export class AccountDeletionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
  ) {}

  async delete(userId: string, dto: DeleteAccountDto) {
    const passwordMode =
      typeof dto.password === 'string' && dto.password.length > 0;
    const otpMode = Boolean(dto.challengeId && dto.code);
    if (
      passwordMode === otpMode ||
      (passwordMode && (dto.challengeId != null || dto.code != null)) ||
      (!passwordMode && dto.password != null)
    )
      throw new BadRequestException(
        'Provide either password or challengeId and code',
      );

    if (otpMode) {
      return this.otp.use(
        { challengeId: dto.challengeId!, code: dto.code! },
        OtpPurpose.SIGN_IN,
        null,
        async (tx, challenge) => {
          const user = await this.lockUser(tx, userId);
          if (!user.phoneVerified || user.phone !== challenge.phone)
            throw new UnauthorizedException('Invalid confirmation');
          await this.erase(tx, user);
          // erase removes all sign-in challenges for this phone, including this one.
          return { consume: false, result: { success: true } };
        },
      );
    }

    const initial = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { phone: true },
    });
    if (!initial) throw new UnauthorizedException();
    return this.prisma.$transaction(async (tx) => {
      // Same order as OTP sign-in: phone advisory lock, then user row.
      if (initial.phone) await this.otp.lockPhone(tx, initial.phone);
      const user = await this.lockUser(tx, userId);
      if (user.phone !== initial.phone)
        throw new ConflictException('Phone changed; retry deletion');
      if (
        !user.password ||
        !(await bcrypt.compare(dto.password!, user.password))
      )
        throw new UnauthorizedException('Invalid confirmation');
      await this.erase(tx, user);
      return { success: true };
    });
  }

  private async lockUser(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${id} FOR NO KEY UPDATE`;
    const user = await tx.user.findFirst({
      where: { id, deletedAt: null, status: Status.ACTIVE },
    });
    if (!user) throw new UnauthorizedException();
    return user;
  }

  private async erase(tx: Prisma.TransactionClient, user: User) {
    const { id: userId, phone } = user;
    await tx.pointsEntry.deleteMany({ where: { userId } });
    await tx.notification.deleteMany({ where: { userId } });
    await tx.deviceToken.deleteMany({ where: { userId } });
    await tx.notificationSettings.deleteMany({ where: { userId } });
    await tx.event.deleteMany({ where: { userId } });
    await this.eraseBrandData(tx, user);
    const receipts = await tx.ownershipClaim.findMany({
      where: { userId, receiptPath: { not: null } },
      select: { receiptPath: true },
    });
    // Durable outbox: deletion cannot commit without persisting the cleanup work.
    await tx.accountDeletionTask.create({
      data: { userId, receiptPaths: receipts.map((r) => r.receiptPath!) },
    });
    const now = new Date();
    await tx.user.update({
      where: { id: userId },
      data: {
        name: 'Deleted user',
        pointsBalance: 0,
        email: null,
        phone: null,
        password: null,
        profileBio: null,
        profileAvatarUrl: null,
        role: 'USER',
        status: 'INACTIVE',
        emailVerified: false,
        phoneVerified: false,
        emailVerificationToken: null,
        passwordResetToken: null,
        passwordResetExpiry: null,
        deletedAt: now,
      },
    });
    await tx.refreshToken.deleteMany({ where: { userId } });
    await tx.shareLink.updateMany({
      where: { card: { userId }, revokedAt: null },
      data: { revokedAt: now },
    });
    await tx.ownershipClaim.updateMany({
      where: { userId, status: 'PENDING' },
      data: { status: 'REJECTED', reviewedAt: now },
    });
    await tx.ownershipClaim.updateMany({
      where: { userId },
      data: { receiptPath: null, receiptMimeType: null, rejectionReason: null },
    });
    if (phone)
      await tx.otpChallenge.deleteMany({
        where: { phone, purpose: 'SIGN_IN', userId: null },
      });
    // LINK_PHONE challenges are cleaned by the worker to avoid reversing the
    // challenge -> user lock order used by phone verification. They cannot
    // authorize anything once the user is inactive.
  }

  private async eraseBrandData(tx: Prisma.TransactionClient, user: User) {
    const memberships = await tx.brandMember.findMany({
      where: { userId: user.id },
      orderBy: { brandId: 'asc' },
    });
    for (const membership of memberships) {
      // Serialize owner departures on the brand, with a deterministic lock order.
      await tx.$queryRaw`SELECT "id" FROM "Brand" WHERE "id" = ${membership.brandId} FOR UPDATE`;
      const remainingOwners = await tx.brandMember.count({
        where: {
          brandId: membership.brandId,
          role: 'OWNER',
          userId: { not: user.id },
          user: { deletedAt: null, status: 'ACTIVE' },
        },
      });
      if (membership.role === 'OWNER' && remainingOwners === 0) {
        const application = await tx.brand.findUniqueOrThrow({
          where: { id: membership.brandId },
        });
        const files = [
          application.businessDocumentPath,
          application.applicationLogoPath,
        ].filter((path): path is string => Boolean(path));
        if (files.length)
          await tx.accountDeletionTask.create({
            data: { receiptPaths: files },
          });
        await tx.brand.updateMany({
          where: { id: membership.brandId, status: 'ACTIVE' },
          data: { status: 'SUSPENDED' },
        });
        await tx.brand.update({
          where: { id: membership.brandId },
          data: {
            contactName: null,
            contactEmail: null,
            contactPhone: null,
            businessDocumentPath: null,
            businessDocumentMimeType: null,
            applicationLogoPath: null,
            reviewReason: null,
          },
        });
        await tx.brandInvite.deleteMany({
          where: { brandId: membership.brandId },
        });
      }
    }
    const contactMatches: Prisma.BrandWhereInput[] = [
      ...(user.email
        ? [
            {
              contactEmail: {
                equals: user.email,
                mode: 'insensitive' as const,
              },
            },
          ]
        : []),
      ...(user.phone ? [{ contactPhone: user.phone }] : []),
    ];
    if (contactMatches.length)
      await tx.brand.updateMany({
        where: { members: { some: { userId: user.id } }, OR: contactMatches },
        data: { contactName: null, contactEmail: null, contactPhone: null },
      });
    await tx.brandMember.deleteMany({ where: { userId: user.id } });
    await tx.brandInvite.deleteMany({
      where: {
        OR: [
          { invitedById: user.id },
          { acceptedById: user.id },
          ...(user.email && user.emailVerified
            ? [{ email: { equals: user.email, mode: 'insensitive' as const } }]
            : []),
          ...(user.phone && user.phoneVerified ? [{ phone: user.phone }] : []),
        ],
      },
    });
    await tx.claimDispute.updateMany({
      where: { userId: user.id },
      data: { reason: 'Deleted user', resolutionReason: null },
    });
    await tx.claimDispute.updateMany({
      where: { resolvedById: user.id },
      data: { resolvedById: null, resolutionReason: null },
    });
    await tx.auditLog.updateMany({
      where: {
        OR: [{ actorId: user.id }, { entityType: 'User', entityId: user.id }],
      },
      data: { actorId: null, metadata: Prisma.DbNull },
    });
  }
}
