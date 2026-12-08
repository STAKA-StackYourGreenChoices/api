import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { OtpPurpose, Prisma, Status } from '../../generated/prisma';
import { safeUserSelect } from '../auth/auth.service';
import { AuthEmails } from '../mail/auth-emails';
import { OtpService } from '../otp/otp.service';
import { VerifyCodeDto } from '../otp/otp.dto';
import { PrismaService } from '../prisma/prisma.service';
import { PointsService } from '../points/points.service';

@Injectable()
export class MeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly emails: AuthEmails,
    private readonly points: PointsService,
  ) {}

  async requestPhone(userId: string, phone: string, ip: string) {
    const owner = await this.prisma.user.findUnique({
      where: { phone },
      select: { id: true },
    });
    if (owner && owner.id !== userId)
      throw new ConflictException('Phone is already in use');
    return this.otp.request(phone, ip, userId);
  }

  async verifyPhone(userId: string, dto: VerifyCodeDto) {
    try {
      return await this.otp.use(
        dto,
        OtpPurpose.LINK_PHONE,
        userId,
        async (tx, challenge) => {
          await this.lockUser(tx, userId);
          const owner = await tx.user.findUnique({
            where: { phone: challenge.phone },
            select: { id: true },
          });
          if (owner && owner.id !== userId)
            throw new ConflictException('Phone is already in use');
          const user = await tx.user.update({
            where: { id: userId },
            data: { phone: challenge.phone, phoneVerified: true },
            select: { ...safeUserSelect, password: true },
          });
          const { password, ...safe } = user;
          await this.points.earn(
            userId,
            'PHONE_VERIFIED',
            userId,
            undefined,
            tx,
          );
          return {
            consume: true,
            result: { ...safe, hasPassword: Boolean(password) },
          };
        },
      );
    } catch (error) {
      this.rethrowConflict(error);
    }
  }

  async removePhone(userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const user = await this.lockUser(tx, userId);
      if (user.phone && (!user.email || !user.password))
        throw new BadRequestException(
          'Add email and password before removing your only sign-in method',
        );
      await tx.user.update({
        where: { id: userId },
        data: { phone: null, phoneVerified: false },
      });
      return { success: true };
    });
  }

  async addEmail(userId: string, email: string) {
    const token = randomBytes(32).toString('hex');
    try {
      const user = await this.prisma.$transaction(async (tx) => {
        const current = await this.lockUser(tx, userId);
        if (current.email)
          throw new ConflictException('An email is already linked');
        const owner = await tx.user.findFirst({
          where: { email: { equals: email, mode: 'insensitive' } },
          select: { id: true },
        });
        if (owner) throw new ConflictException('Email is already in use');
        return tx.user.update({
          where: { id: userId },
          data: {
            email,
            emailVerified: false,
            emailVerificationToken: token,
            passwordResetToken: null,
            passwordResetExpiry: null,
          },
          select: { name: true },
        });
      });
      await this.emails.sendVerification(email, user.name, token);
      return { success: true };
    } catch (error) {
      this.rethrowConflict(error);
    }
  }

  async setPassword(userId: string, value: string) {
    const password = await bcrypt.hash(value, 10);
    return this.prisma.$transaction(async (tx) => {
      const user = await this.lockUser(tx, userId);
      if (user.password)
        throw new ConflictException(
          'Use /auth/change-password to change an existing password',
        );
      await tx.user.update({
        where: { id: userId },
        data: { password, passwordResetToken: null, passwordResetExpiry: null },
      });
      await tx.refreshToken.deleteMany({ where: { userId } });
      return { success: true };
    });
  }

  private async lockUser(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${id} FOR NO KEY UPDATE`;
    const user = await tx.user.findFirst({
      where: { id, status: Status.ACTIVE, deletedAt: null },
    });
    if (!user) throw new UnauthorizedException();
    return user;
  }
  private rethrowConflict(error: unknown): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    )
      throw new ConflictException('Email or phone is already in use');
    throw error;
  }
}
