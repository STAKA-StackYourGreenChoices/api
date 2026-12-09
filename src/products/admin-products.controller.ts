import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Role } from '../../generated/prisma';
import { AuditService } from '../audit/audit.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { RequestUser } from '../auth/request-user';
import { SignedLinkDto } from '../ownership/dto/ownership.dto';
import { HideProductDto } from './dto/brand-product.dto';
import { ProductDto } from './dto/product.dto';
import { ProductExtrasService } from './product-extras.service';
import { ProductsService } from './products.service';

/**
 * STAKA admins no longer edit the catalog (brands do). They can hide a
 * product that breaks the rules, and read certificates.
 */
@ApiTags('admin')
@Roles(Role.ADMIN)
@Controller('admin/products')
export class AdminProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly extras: ProductExtrasService,
    private readonly audit: AuditService,
  ) {}

  @Post(':id/hide')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ProductDto })
  @ApiNotFoundResponse()
  async hide(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: RequestUser,
    @Body() dto: HideProductDto,
  ) {
    const product = await this.products.setHidden(id, true);
    await this.audit.record({
      actorId: admin.id,
      action: 'product.hide',
      entityType: 'Product',
      entityId: id,
      brandId: product.brand.id,
      metadata: { reason: dto.reason },
    });
    return product;
  }

  @Post(':id/unhide')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ProductDto })
  @ApiNotFoundResponse()
  async unhide(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: RequestUser,
  ) {
    const product = await this.products.setHidden(id, false);
    await this.audit.record({
      actorId: admin.id,
      action: 'product.unhide',
      entityType: 'Product',
      entityId: id,
      brandId: product.brand.id,
    });
    return product;
  }

  @Get(':id/certificate')
  @ApiOkResponse({ type: SignedLinkDto })
  @ApiNotFoundResponse({ description: 'No certificate uploaded' })
  certificate(@Param('id', ParseUUIDPipe) id: string) {
    return this.extras.certificateLink(id);
  }
}
