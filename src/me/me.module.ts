import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { OtpModule } from '../otp/otp.module';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { AttemptLimitInterceptor } from '../auth/attempts/attempt-limit.interceptor';
import { MeController } from './me.controller';
import { MeService } from './me.service';
import { AccountDataService } from './account-data.service';
import { AccountDataController } from './account-data.controller';

@Module({
  imports: [MailModule, OtpModule, RateLimitModule],
  controllers: [MeController, AccountDataController],
  providers: [MeService, AttemptLimitInterceptor, AccountDataService],
})
export class MeModule {}
