import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createHmac,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import {
  OtpChallenge,
  OtpPurpose,
  Prisma,
  Status,
} from '../../generated/prisma';
import { AuthService, safeUserSelect } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import { TooManyAttemptsException } from '../rate-limit/too-many-attempts.exception';
import { SmsSender } from './sms.sender';
import { PointsService } from '../points/points.service';
import { VerifyCodeDto, VerifyOtpDto } from './otp.dto';

@Injectable()
export class OtpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limits: RateLimitService,
    private readonly config: ConfigService,
    private readonly sms: SmsSender,
    private readonly auth: AuthService,
    private readonly points: PointsService,
  ) {}

  async request(phone: string, ip: string, userId?: string) {
    await this.limits.take([
      { scope: 'otp-resend', identity: phone, limit: 1, windowMs: 30000 },
      { scope: 'otp-phone', identity: phone, limit: 5, windowMs: 3600000 },
      { scope: 'otp-ip', identity: ip, limit: 20, windowMs: 3600000 },
    ]);
    const id = randomUUID();
    const code = String(randomInt(0, 1000000)).padStart(6, '0');
    const purpose = userId ? OtpPurpose.LINK_PHONE : OtpPurpose.SIGN_IN;
    await this.prisma.$transaction(async (tx) => {
      await this.lockPhone(tx, phone);
      if (userId) {
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
        const user = await tx.user.findFirst({
          where: { id: userId, deletedAt: null, status: Status.ACTIVE },
          select: { id: true },
        });
        if (!user) throw new UnauthorizedException();
      }
      await tx.otpChallenge.updateMany({
        where: { phone, purpose, userId: userId ?? null, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      await tx.otpChallenge.create({
        data: {
          id,
          phone,
          purpose,
          userId,
          codeHash: this.hash(id, code),
          expiresAt: new Date(Date.now() + 300000),
        },
      });
    });
    await this.sms.sendCode(phone, code);
    return { challengeId: id, expiresInSeconds: 300, resendInSeconds: 30 };
  }

  verifySignIn(dto: VerifyOtpDto) {
    return this.use<
      | { result: 'NAME_REQUIRED' }
      | ({ result: 'SIGNED_IN'; isNewUser: boolean } & Awaited<
          ReturnType<AuthService['issueTokens']>
        >)
    >(dto, OtpPurpose.SIGN_IN, null, async (tx, challenge) => {
      await this.lockPhone(tx, challenge.phone);
      // Serialize with unlinking so an old code cannot re-verify a removed phone.
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "phone" = ${challenge.phone} FOR NO KEY UPDATE`;
      let user = await tx.user.findUnique({
        where: { phone: challenge.phone },
        select: { ...safeUserSelect, password: true, deletedAt: true },
      });
      if (user && (user.deletedAt || user.status !== Status.ACTIVE))
        throw new UnauthorizedException('Invalid or expired code');
      if (!user && !dto.name)
        return { consume: false, result: { result: 'NAME_REQUIRED' as const } };
      const isNewUser = !user;
      if (!user) {
        user = await tx.user.create({
          data: {
            phone: challenge.phone,
            phoneVerified: true,
            name: dto.name!,
          },
          select: { ...safeUserSelect, password: true, deletedAt: true },
        });
      } else {
        user = await tx.user.update({
          where: { id: user.id },
          data: { phoneVerified: true },
          select: { ...safeUserSelect, password: true, deletedAt: true },
        });
      }
      const { password, deletedAt, ...safe } = user;
      await this.points.earn(user.id, 'PHONE_VERIFIED', user.id, undefined, tx);
      void deletedAt;
      return {
        consume: true,
        result: {
          result: 'SIGNED_IN' as const,
          ...(await this.auth.issueTokens(safe, tx, Boolean(password))),
          isNewUser,
        },
      };
    });
  }

  /** Row locking makes wrong attempts and one-time consumption atomic. */
  async use<T>(
    dto: VerifyCodeDto,
    purpose: OtpPurpose,
    userId: string | null,
    action: (
      tx: Prisma.TransactionClient,
      challenge: OtpChallenge,
    ) => Promise<{ consume: boolean; result: T }>,
  ): Promise<T> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const initial = await tx.otpChallenge.findUnique({
        where: { id: dto.challengeId },
      });
      if (!initial) return { kind: 'invalid' as const };
      await this.lockPhone(tx, initial.phone);
      await tx.$queryRaw`SELECT "id" FROM "OtpChallenge" WHERE "id" = ${dto.challengeId} FOR UPDATE`;
      const challenge = await tx.otpChallenge.findUnique({
        where: { id: dto.challengeId },
      });
      if (
        !challenge ||
        challenge.consumedAt ||
        challenge.expiresAt <= new Date() ||
        challenge.purpose !== purpose ||
        challenge.userId !== userId
      )
        return { kind: 'invalid' as const };
      if (challenge.attempts >= 5)
        return {
          kind: 'limited' as const,
          seconds: Math.max(
            1,
            Math.ceil((challenge.expiresAt.getTime() - Date.now()) / 1000),
          ),
        };
      if (
        !timingSafeEqual(
          Buffer.from(challenge.codeHash, 'hex'),
          Buffer.from(this.hash(challenge.id, dto.code), 'hex'),
        )
      ) {
        await tx.otpChallenge.update({
          where: { id: challenge.id },
          data: { attempts: { increment: 1 } },
        });
        return { kind: 'invalid' as const };
      }
      const response = await action(tx, challenge);
      if (response.consume)
        await tx.otpChallenge.update({
          where: { id: challenge.id },
          data: { consumedAt: new Date() },
        });
      return { kind: 'success' as const, result: response.result };
    });
    if (outcome.kind === 'limited')
      throw new TooManyAttemptsException(outcome.seconds);
    if (outcome.kind === 'invalid')
      throw new UnauthorizedException('Invalid or expired code');
    return outcome.result;
  }

  async lockPhone(tx: Prisma.TransactionClient, phone: string) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${phone}, 0))::text`;
  }
  private hash(id: string, code: string) {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET'))
      .update(`otp:${id}:${code}`)
      .digest('hex');
  }
}
