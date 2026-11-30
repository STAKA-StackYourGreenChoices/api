import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ReceiptStorageService } from '../ownership/receipt-storage.service';

@Injectable()
export class AccountDeletionWorker
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(AccountDeletionWorker.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  constructor(
    private readonly prisma: PrismaService,
    private readonly receipts: ReceiptStorageService,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => {
      void this.runOnce().catch(() =>
        this.logger.error('Account cleanup polling failed'),
      );
    }, 60000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }
  runOnce(): Promise<void> {
    if (!this.running)
      this.running = this.processBatch().finally(() => {
        this.running = undefined;
      });
    return this.running;
  }
  private async processBatch() {
    const now = new Date();
    const tasks = await this.prisma.accountDeletionTask.findMany({
      where: { availableAt: { lte: now } },
      orderBy: { availableAt: 'asc' },
      take: 10,
    });
    for (const task of tasks) {
      const lease = new Date(Date.now() + 300000);
      const claimed = await this.prisma.accountDeletionTask.updateMany({
        where: { id: task.id, availableAt: task.availableAt },
        data: { availableAt: lease, attempts: { increment: 1 } },
      });
      if (!claimed.count) continue;
      try {
        for (const path of task.receiptPaths) await this.receipts.remove(path);
        if (task.userId)
          await this.prisma.otpChallenge.deleteMany({
            where: { userId: task.userId },
          });
        await this.prisma.accountDeletionTask.deleteMany({
          where: { id: task.id, availableAt: lease },
        });
      } catch {
        const delay = Math.min(
          3600000,
          60000 * 2 ** Math.min(task.attempts, 6),
        );
        await this.prisma.accountDeletionTask.updateMany({
          where: { id: task.id, availableAt: lease },
          data: { availableAt: new Date(Date.now() + delay) },
        });
        this.logger.warn(
          'Account cleanup will retry; inspect the account deletion task backlog',
        );
      }
    }
  }
}
