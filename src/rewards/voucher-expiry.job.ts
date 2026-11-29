import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RewardsService } from './rewards.service';

/**
 * Marks voucher codes past their expiry date as EXPIRED, every
 * VOUCHER_EXPIRY_INTERVAL_MINUTES (default 60; 0 switches it off). Redeeming
 * already skips expired codes, so this only keeps stock figures tidy. The
 * BullMQ scheduler from the platform foundations can take this over.
 */
@Injectable()
export class VoucherExpiryJob
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(VoucherExpiryJob.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly rewards: RewardsService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap() {
    const minutes = Number(
      this.config.get<string>('VOUCHER_EXPIRY_INTERVAL_MINUTES') ?? 60,
    );
    if (!(minutes > 0)) return;
    this.timer = setInterval(() => void this.run(), minutes * 60_000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async run(now = new Date()): Promise<number> {
    try {
      const count = await this.rewards.expireCodes(now);
      if (count) this.logger.log(`Expired ${count} voucher code(s)`);
      return count;
    } catch (error) {
      this.logger.error(`Voucher expiry failed: ${String(error)}`);
      return 0;
    }
  }
}
