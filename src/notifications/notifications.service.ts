import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { PushSender } from './push.sender';

/** Delivers durable notification jobs with retries and channel checkpoints. */
@Injectable()
export class NotificationsService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(NotificationsService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly push: PushSender,
  ) {}
  onApplicationBootstrap() {
    this.timer = setInterval(() => {
      void this.runOnce().catch(() =>
        this.logger.error('Notification worker failed'),
      );
    }, 60000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }
  async enqueue(
    userId: string,
    kind: string,
    title: string,
    body: string,
    key: string,
    tx?: Prisma.TransactionClient,
  ) {
    const write = async (client: Prisma.TransactionClient) => {
      await client.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR NO KEY UPDATE`;
      if (
        !(await client.user.findFirst({
          where: { id: userId, deletedAt: null, status: 'ACTIVE' },
        }))
      )
        return null;
      const dedupeKey = `${userId}:${key}`;
      return client.notification.upsert({
        where: { dedupeKey },
        create: { userId, kind, title, body, dedupeKey },
        update: {},
      });
    };
    return tx ? write(tx) : this.prisma.$transaction(write);
  }
  runOnce(): Promise<void> {
    if (!this.running)
      this.running = this.process().finally(() => {
        this.running = undefined;
      });
    return this.running;
  }
  async batchClaims() {
    const groups = await this.prisma.$queryRaw<
      { brandId: string; hour: Date; count: number }[]
    >`SELECT "brandId",date_trunc('hour',"createdAt") AS hour,COUNT(*)::integer AS count FROM "OwnershipClaim" WHERE status='PENDING' AND "createdAt"<date_trunc('hour',CURRENT_TIMESTAMP AT TIME ZONE 'UTC') GROUP BY 1,2`;
    for (const group of groups) {
      const members = await this.prisma.brandMember.findMany({
        where: {
          brandId: group.brandId,
          brand: { status: 'ACTIVE' },
          user: { deletedAt: null, status: 'ACTIVE' },
        },
        select: { userId: true },
      });
      for (const member of members) {
        const settings = await this.prisma.notificationSettings.findUnique({
          where: { userId: member.userId },
        });
        if (settings?.brandClaims === false) continue;
        await this.enqueue(
          member.userId,
          'BRAND_CLAIMS',
          'New ownership claims',
          `${group.count} claim(s) are waiting for your brand to review.`,
          `claims:${group.brandId}:${group.hour.toISOString()}`,
        );
      }
    }
  }
  private async process() {
    await this.batchClaims();
    const jobs = await this.prisma.notification.findMany({
      where: { deliveredAt: null, availableAt: { lte: new Date() } },
      orderBy: { availableAt: 'asc' },
      take: 20,
    });
    for (const job of jobs) {
      const lease = new Date(Date.now() + 300000);
      const claimed = await this.prisma.notification.updateMany({
        where: { id: job.id, deliveredAt: null, availableAt: job.availableAt },
        data: { availableAt: lease, attempts: { increment: 1 } },
      });
      if (!claimed.count) continue;
      try {
        const user = await this.prisma.user.findFirst({
          where: { id: job.userId, deletedAt: null, status: 'ACTIVE' },
          include: { notificationSettings: true, devices: true },
        });
        if (!user) {
          await this.prisma.notification.deleteMany({ where: { id: job.id } });
          continue;
        }
        const settings = user.notificationSettings;
        if (
          !job.emailSentAt &&
          settings?.email !== false &&
          user.email &&
          user.emailVerified
        ) {
          await this.mail.send(
            { to: user.email, subject: job.title, text: job.body },
            true,
          );
          await this.prisma.notification.updateMany({
            where: { id: job.id, availableAt: lease },
            data: { emailSentAt: new Date() },
          });
        }
        if (!job.pushSentAt && settings?.push !== false) {
          const invalid = await this.push.send(
            user.devices.map((device) => device.token),
            job.title,
            job.body,
          );
          if (invalid.length)
            await this.prisma.deviceToken.deleteMany({
              where: { token: { in: invalid }, userId: user.id },
            });
          await this.prisma.notification.updateMany({
            where: { id: job.id, availableAt: lease },
            data: { pushSentAt: new Date() },
          });
        }
        await this.prisma.notification.updateMany({
          where: { id: job.id, availableAt: lease },
          data: { deliveredAt: new Date() },
        });
      } catch {
        await this.prisma.notification.updateMany({
          where: { id: job.id, availableAt: lease },
          data: {
            availableAt: new Date(
              Date.now() +
                Math.min(3600000, 60000 * 2 ** Math.min(job.attempts, 6)),
            ),
          },
        });
        this.logger.warn('Notification scheduled for retry');
      }
    }
  }
}
