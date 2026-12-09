import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import {
  AdminRewardsController,
  BrandRewardsController,
  RewardsController,
} from './rewards.controller';
import { RewardsService } from './rewards.service';
import { VoucherCipher } from './voucher-cipher';
import { VoucherExpiryJob } from './voucher-expiry.job';

@Module({
  imports: [AuditModule],
  controllers: [
    RewardsController,
    BrandRewardsController,
    AdminRewardsController,
  ],
  providers: [
    {
      provide: VoucherCipher,
      useFactory: () => VoucherCipher.fromEnv(process.env),
    },
    RewardsService,
    VoucherExpiryJob,
  ],
})
export class RewardsModule {}
