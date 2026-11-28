import { Module } from '@nestjs/common';
import { AdminClaimsController } from './admin-claims.controller';
import { BrandClaimsController } from './brand-claims.controller';
import { ClaimReviewService } from './claim-review.service';
import {
  CardOwnershipController,
  ClaimsController,
} from './ownership.controller';
import { OwnershipService } from './ownership.service';
import { ReceiptStorageService } from './receipt-storage.service';

@Module({
  controllers: [
    CardOwnershipController,
    ClaimsController,
    BrandClaimsController,
    AdminClaimsController,
  ],
  providers: [OwnershipService, ClaimReviewService, ReceiptStorageService],
  exports: [ReceiptStorageService],
})
export class OwnershipModule {}
