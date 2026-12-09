import {
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { Role } from '../../generated/prisma';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { isAdmin, type RequestUser } from '../auth/request-user';
import {
  ProductDto,
  ProductLookupDto,
  ProductPageDto,
} from './dto/product.dto';
import { ProductQueryDto } from './dto/product-input.dto';
import { IMPORT_TEMPLATE } from './product-import.service';
import { ProductsService } from './products.service';

const BRANDS_OWN_CATALOG =
  'Brands manage their own catalog now: use /brand/{brandId}/products. Admins can hide a product with POST /admin/products/{id}/hide.';

@ApiTags('Products')
@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  @ApiOkResponse({
    type: ProductPageDto,
    description: 'Hidden products are listed for admins only',
  })
  findAll(@Query() query: ProductQueryDto, @CurrentUser() user: RequestUser) {
    return this.products.findAll(query, isAdmin(user) ? {} : { hidden: false });
  }

  @Get('gtin/:gtin')
  @ApiOkResponse({
    type: ProductLookupDto,
    description:
      'Any variant GTIN finds the product; matchedVariant is the scanned size/colour',
  })
  @ApiBadRequestResponse({ description: 'Not a valid GTIN' })
  @ApiNotFoundResponse({ description: 'No product found for this GTIN' })
  findByGtin(@Param('gtin') gtin: string, @CurrentUser() user: RequestUser) {
    return this.products.findByGtin(gtin, { includeHidden: isAdmin(user) });
  }

  @Get('sku/:sku')
  @ApiOkResponse({
    type: ProductLookupDto,
    description: "Matches any variant SKU or another shop's code for it",
  })
  @ApiNotFoundResponse({ description: 'No product found for this SKU' })
  findBySku(@Param('sku') sku: string, @CurrentUser() user: RequestUser) {
    return this.products.findBySku(sku, { includeHidden: isAdmin(user) });
  }

  @Get('import/template')
  @Roles(Role.ADMIN)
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
  @Roles(Role.ADMIN)
  @ApiOperation({ deprecated: true, summary: 'Retired: brands import' })
  @ApiForbiddenResponse({ description: BRANDS_OWN_CATALOG })
  importCsv(): never {
    throw new ForbiddenException(BRANDS_OWN_CATALOG);
  }

  @Get(':id')
  @ApiOkResponse({ type: ProductDto })
  @ApiNotFoundResponse()
  findById(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.products.findById(id, isAdmin(user) ? {} : { hidden: false });
  }

  @Post()
  @Roles(Role.ADMIN)
  @ApiOperation({ deprecated: true, summary: 'Retired: brands create' })
  @ApiForbiddenResponse({ description: BRANDS_OWN_CATALOG })
  create(): never {
    throw new ForbiddenException(BRANDS_OWN_CATALOG);
  }

  @Patch(':id')
  @Roles(Role.ADMIN)
  @ApiOperation({ deprecated: true, summary: 'Retired: brands edit' })
  @ApiForbiddenResponse({ description: BRANDS_OWN_CATALOG })
  update(): never {
    throw new ForbiddenException(BRANDS_OWN_CATALOG);
  }

  @Delete(':id')
  @Roles(Role.ADMIN)
  @ApiOperation({ deprecated: true, summary: 'Retired: brands delete' })
  @ApiForbiddenResponse({ description: BRANDS_OWN_CATALOG })
  remove(): never {
    throw new ForbiddenException(BRANDS_OWN_CATALOG);
  }
}
