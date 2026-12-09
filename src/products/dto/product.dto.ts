import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ProductCategory } from '../../../generated/prisma';

export class BrandDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiPropertyOptional() description?: string;
  @ApiPropertyOptional() logoUrl?: string;
}

export class SustainabilityInfoDto {
  @ApiProperty({ description: 'Estimated carbon footprint in grams of CO2e' })
  carbonScoreGrams!: number;

  @ApiProperty({ minimum: 0, maximum: 100 })
  recyclabilityPercent!: number;

  @ApiProperty({
    description:
      'True when a third party has verified the claims; false means the figures are stated by the brand',
  })
  verified!: boolean;

  @ApiPropertyOptional() verifiedAt?: Date;

  @ApiPropertyOptional({ example: 'Global Recycled Standard' })
  certifierName?: string;

  @ApiProperty({
    description: "True when the brand uploaded the certifier's certificate",
  })
  hasCertificate!: boolean;
}

export class SkuAliasDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'MYN-889911', description: "Another shop's code" })
  code!: string;
  @ApiPropertyOptional({ example: 'Myntra' }) source?: string;
}

/** One size/colour of a product, with its own barcode and SKU. */
export class ProductVariantDto {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'Always the 14-digit GTIN form' })
  gtin!: string;
  @ApiProperty() sku!: string;
  @ApiPropertyOptional({ example: 'M' }) size?: string;
  @ApiPropertyOptional({ example: 'Forest green' }) colour?: string;
  @ApiProperty({
    description:
      'The variant whose GTIN and SKU the product shows at the top level',
  })
  isPrimary!: boolean;
  @ApiProperty({ type: () => [SkuAliasDto] }) aliases!: SkuAliasDto[];
}

export class ProductDto {
  @ApiProperty() id!: string;

  @ApiProperty({
    description: "Always the 14-digit GTIN form; the primary variant's GTIN",
  })
  gtin!: string;

  @ApiProperty({ description: "The primary variant's SKU" }) sku!: string;
  @ApiProperty() name!: string;
  @ApiPropertyOptional() description?: string;
  @ApiPropertyOptional() imageUrl?: string;
  @ApiPropertyOptional({ enum: ProductCategory, enumName: 'ProductCategory' })
  category?: ProductCategory;
  @ApiPropertyOptional({ example: 'TT-TEE-01' }) styleCode?: string;
  @ApiProperty({ type: () => BrandDto }) brand!: BrandDto;
  @ApiProperty({
    description:
      'Hidden by a STAKA admin: scans and search no longer find it; existing cards stay',
  })
  hidden!: boolean;
  @ApiProperty({
    type: () => [ProductVariantDto],
    description: 'All sizes/colours, primary first',
  })
  variants!: ProductVariantDto[];

  @ApiPropertyOptional({ type: () => SustainabilityInfoDto })
  sustainabilityInfo?: SustainabilityInfoDto;

  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

export class ProductPageDto {
  @ApiProperty({ type: [ProductDto] }) items!: ProductDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}

/** A barcode or SKU lookup: the product plus the variant the code belongs to. */
export class ProductLookupDto extends ProductDto {
  @ApiPropertyOptional({
    type: () => ProductVariantDto,
    description:
      'The size/colour whose GTIN or SKU was looked up. Absent only for products created before variants existed.',
  })
  matchedVariant?: ProductVariantDto;
}
