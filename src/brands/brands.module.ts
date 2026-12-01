import { Module } from '@nestjs/common';
import { BrandsController } from './brands.controller';
import { BrandsService } from './brands.service';
import { BrandMemberGuard } from './brand-member.guard';

@Module({
  controllers: [BrandsController],
  providers: [BrandsService, BrandMemberGuard],
  exports: [BrandMemberGuard],
})
export class BrandsModule {}
