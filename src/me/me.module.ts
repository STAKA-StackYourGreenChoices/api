import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { OtpModule } from '../otp/otp.module';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { AttemptLimitInterceptor } from '../auth/attempts/attempt-limit.interceptor';
import { MeController } from './me.controller';
import { MeService } from './me.service';

@Module({
  imports: [MailModule, OtpModule, RateLimitModule],
  controllers: [MeController],
  providers: [MeService, AttemptLimitInterceptor],
})
export class MeModule {}
