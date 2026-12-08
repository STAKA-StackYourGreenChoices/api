import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { OtpController } from './otp.controller';
import { OtpService } from './otp.service';
import { ConsoleSmsSender, SmsSender } from './sms.sender';

@Module({
  imports: [AuthModule, RateLimitModule],
  controllers: [OtpController],
  providers: [OtpService, { provide: SmsSender, useClass: ConsoleSmsSender }],
  exports: [OtpService],
})
export class OtpModule {}
