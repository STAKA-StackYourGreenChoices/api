import { Module } from '@nestjs/common';
import { BrandsController } from './brands.controller';
import { BrandsService } from './brands.service';
import { BrandMemberGuard } from './brand-member.guard';
import { OnboardingService } from './onboarding.service';
import { OnboardingController } from './onboarding.controller';
import { AuditModule } from '../audit/audit.module';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { AttemptLimitInterceptor } from '../auth/attempts/attempt-limit.interceptor';

@Module({
  imports: [AuditModule, RateLimitModule],
  controllers: [BrandsController, OnboardingController],
  providers: [
    BrandsService,
    BrandMemberGuard,
    OnboardingService,
    AttemptLimitInterceptor,
  ],
  exports: [BrandMemberGuard],
})
export class BrandsModule {}
