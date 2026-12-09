import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseBoolPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiProduces,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/request-user';
import { BrandMemberGuard } from '../brands/brand-member.guard';
import {
  CurrentBrand,
  type BrandAccess,
} from '../brands/current-brand.decorator';
import { SignedLinkDto } from '../ownership/dto/ownership.dto';
import { PrismaService } from '../prisma/prisma.service';
import {
  AliasInputDto,
  BrandProductInputDto,
  BrandProductQueryDto,
  UpdateBrandProductDto,
} from './dto/brand-product.dto';
import { ProductDto, ProductPageDto, SkuAliasDto } from './dto/product.dto';
import {
  MAX_CERTIFICATE_BYTES,
  ProductExtrasService,
} from './product-extras.service';
import {
  IMPORT_TEMPLATE,
  ImportReportDto,
  ProductImportService,
} from './product-import.service';
import { ProductsService } from './products.service';

const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const fileBody = {
  schema: {
    type: 'object',
    required: ['file'],
    properties: { file: { type: 'string', format: 'binary' } },
  },
};

/**
 * A brand team's own catalog. Every route is scoped to :brandId and guarded
 * by membership: another brand's id is a 404, a brand that isn't active is a 403.
 */
@ApiTags('brand portal')
@UseGuards(BrandMemberGuard)
@ApiNotFoundResponse({ description: 'Not a member of this brand' })
@ApiForbiddenResponse({
  description: 'Brand is pending, rejected or suspended',
})
@Controller('brand/:brandId/products')
export class BrandProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly importer: ProductImportService,
    private readonly extras: ProductExtrasService,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @ApiOkResponse({ type: ProductPageDto })
  list(
    @CurrentBrand() brand: BrandAccess,
    @Query() query: BrandProductQueryDto,
  ) {
    return this.products.findAll(query, { brandId: brand.brandId });
  }

  @Get('import/template')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header(
    'Content-Disposition',
    'attachment; filename="staka-products-template.csv"',
  )
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV header plus example rows' })
  importTemplate() {
    return IMPORT_TEMPLATE;
  }

  @Post('import')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_IMPORT_BYTES, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(fileBody)
  @ApiQuery({
    name: 'dryRun',
    required: false,
    type: Boolean,
    description: 'Validate and report without saving',
  })
  @ApiOkResponse({
    type: ImportReportDto,
    description: "Every row's brandName must be this brand's name",
  })
  async importCsv(
    @CurrentBrand() brand: BrandAccess,
    @CurrentUser() user: RequestUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Query('dryRun', new ParseBoolPipe({ optional: true })) dryRun = false,
  ) {
    if (!file)
      throw new BadRequestException('Attach a CSV file in the "file" field');
    if (!/\.csv$/i.test(file.originalname)) {
      throw new BadRequestException('Only .csv files can be imported');
    }
    const { name } = await this.prisma.brand.findUniqueOrThrow({
      where: { id: brand.brandId },
      select: { name: true },
    });
    const report = await this.importer.import(file.buffer, dryRun, {
      brandId: brand.brandId,
      brandName: name,
    });
    if (!dryRun) {
      await this.audit.record({
        actorId: user.id,
        action: 'product.import',
        entityType: 'Brand',
        entityId: brand.brandId,
        brandId: brand.brandId,
        metadata: { created: report.created, updated: report.updated },
      });
    }
    return report;
  }

  @Get(':id')
  @ApiOkResponse({ type: ProductDto })
  findOne(
    @CurrentBrand() brand: BrandAccess,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.products.findById(id, { brandId: brand.brandId });
  }

  @Post()
  @ApiCreatedResponse({ type: ProductDto })
  @ApiConflictResponse({
    description:
      'A GTIN, SKU or shop code belongs to another product (named in `code`/`field`)',
  })
  async create(
    @CurrentBrand() brand: BrandAccess,
    @CurrentUser() user: RequestUser,
    @Body() dto: BrandProductInputDto,
  ) {
    const product = await this.products.create(dto, {
      brandId: brand.brandId,
    });
    await this.audit.record({
      actorId: user.id,
      action: 'product.create',
      entityType: 'Product',
      entityId: product.id,
      brandId: brand.brandId,
    });
    return product;
  }

  @Patch(':id')
  @ApiOkResponse({ type: ProductDto })
  @ApiConflictResponse({
    description:
      'A code belongs to another product, or a removed variant has been scanned',
  })
  async update(
    @CurrentBrand() brand: BrandAccess,
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBrandProductDto,
  ) {
    const product = await this.products.update(id, dto, {
      brandId: brand.brandId,
    });
    await this.audit.record({
      actorId: user.id,
      action: 'product.update',
      entityType: 'Product',
      entityId: id,
      brandId: brand.brandId,
    });
    return product;
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  @ApiConflictResponse({ description: 'Shoppers hold cards for this product' })
  async remove(
    @CurrentBrand() brand: BrandAccess,
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.products.remove(id, { brandId: brand.brandId });
    await this.audit.record({
      actorId: user.id,
      action: 'product.delete',
      entityType: 'Product',
      entityId: id,
      brandId: brand.brandId,
    });
  }

  @Post(':id/certificate')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_CERTIFICATE_BYTES + 1, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(fileBody)
  @ApiNoContentResponse({
    description: 'Stored privately; replaces any earlier certificate',
  })
  @ApiConflictResponse({ description: 'Figures are not marked verified' })
  async uploadCertificate(
    @CurrentBrand() brand: BrandAccess,
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    if (!file) {
      throw new BadRequestException(
        'Attach the certificate in the "file" field',
      );
    }
    await this.extras.uploadCertificate(
      id,
      { brandId: brand.brandId },
      file.buffer,
    );
    await this.audit.record({
      actorId: user.id,
      action: 'product.certificate',
      entityType: 'Product',
      entityId: id,
      brandId: brand.brandId,
    });
  }

  @Get(':id/certificate')
  @ApiOkResponse({
    type: SignedLinkDto,
    description: 'A 5-minute signed link to the certificate',
  })
  certificate(
    @CurrentBrand() brand: BrandAccess,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.extras.certificateLink(id, { brandId: brand.brandId });
  }

  @Post(':id/variants/:variantId/aliases')
  @ApiCreatedResponse({ type: SkuAliasDto })
  @ApiConflictResponse({
    description: 'The code is a SKU or shop code of another product',
  })
  addAlias(
    @CurrentBrand() brand: BrandAccess,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body() dto: AliasInputDto,
  ) {
    return this.extras.addAlias(id, variantId, { brandId: brand.brandId }, dto);
  }

  @Delete(':id/variants/:variantId/aliases/:aliasId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  removeAlias(
    @CurrentBrand() brand: BrandAccess,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Param('aliasId', ParseUUIDPipe) aliasId: string,
  ) {
    return this.extras.removeAlias(id, variantId, aliasId, {
      brandId: brand.brandId,
    });
  }
}
