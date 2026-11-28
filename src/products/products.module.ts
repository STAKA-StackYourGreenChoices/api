import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AdminProductsController } from './admin-products.controller';
import { BrandProductsController } from './brand-products.controller';
import { ProductExtrasService } from './product-extras.service';
import { ProductImportService } from './product-import.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

@Module({
  imports: [AuditModule],
  controllers: [
    ProductsController,
    BrandProductsController,
    AdminProductsController,
  ],
  providers: [ProductsService, ProductImportService, ProductExtrasService],
  exports: [ProductsService],
})
export class ProductsModule {}
