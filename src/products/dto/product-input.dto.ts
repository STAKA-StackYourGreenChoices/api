import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsDate,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { ProductCategory } from '../../../generated/prisma';

export const MAX_VARIANTS = 100;
export const MAX_ALIASES = 20;

export class SustainabilityInput {
  @ApiProperty({ example: 120, description: 'Grams of CO2e', minimum: 0 })
  @IsInt()
  @Min(0)
  carbonScoreGrams!: number;

  @ApiProperty({ example: 95, minimum: 0, maximum: 100 })
  @IsInt()
  @Min(0)
  @Max(100)
  recyclabilityPercent!: number;

  @ApiProperty({
    description: 'True only when a third party has verified the figures',
  })
  @IsBoolean()
  verified!: boolean;

  @ApiPropertyOptional({
    description: 'Defaults to now when verified is true; cleared when false',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  verifiedAt?: Date;

  @ApiPropertyOptional({ example: 'Global Recycled Standard', maxLength: 200 })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  certifierName?: string;
}

export class VariantInput {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'On update: the variant to keep and change. Leave out for a new variant.',
  })
  @IsOptional()
  @IsUUID()
  id?: string;

  @ApiProperty({
    example: '0614141000418',
    description: '8, 12, 13 or 14 digits; stored as 14 digits',
  })
  @IsString()
  @Length(1, 32)
  gtin!: string;

  @ApiProperty({ example: 'TT-TEE-01-M', maxLength: 64 })
  @IsString()
  @Length(1, 64)
  sku!: string;

  @ApiPropertyOptional({ example: 'M', maxLength: 30 })
  @IsOptional()
  @IsString()
  @Length(1, 30)
  size?: string;

  @ApiPropertyOptional({ example: 'Forest green', maxLength: 50 })
  @IsOptional()
  @IsString()
  @Length(1, 50)
  colour?: string;

  @ApiPropertyOptional({
    type: [String],
    example: ['MYN-889911'],
    description:
      "Other shops' codes for this variant, so order match finds it. Replaces the existing list.",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ALIASES)
  @IsString({ each: true })
  @Length(1, 64, { each: true })
  aliases?: string[];
}

export class CreateProductDto {
  @ApiPropertyOptional({
    example: '0614141000418',
    description:
      'Shortcut for a product with one variant. Leave out when sending `variants`.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 32)
  gtin?: string;

  @ApiPropertyOptional({
    example: 'SKU-ECO-01',
    maxLength: 64,
    description:
      'Shortcut for a product with one variant. Leave out when sending `variants`.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 64)
  sku?: string;

  @ApiPropertyOptional({
    type: () => [VariantInput],
    description:
      'Every size/colour. The first one is the primary variant. On update the list replaces the current one.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_VARIANTS)
  @ValidateNested({ each: true })
  @Type(() => VariantInput)
  variants?: VariantInput[];

  @ApiPropertyOptional({ enum: ProductCategory, enumName: 'ProductCategory' })
  @IsOptional()
  @IsEnum(ProductCategory)
  category?: ProductCategory;

  @ApiPropertyOptional({ example: 'TT-TEE-01', maxLength: 64 })
  @IsOptional()
  @IsString()
  @Length(1, 64)
  styleCode?: string;

  @ApiProperty({ example: 'Organic Cotton Tee', maxLength: 200 })
  @IsString()
  @Length(1, 200)
  name!: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @Length(0, 2000)
  description?: string;

  @ApiPropertyOptional({ example: 'https://example.com/tee.jpg' })
  @IsOptional()
  @IsUrl({ protocols: ['https', 'http'], require_protocol: true })
  imageUrl?: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  brandId!: string;

  @ApiPropertyOptional({ type: () => SustainabilityInput })
  @IsOptional()
  @ValidateNested()
  @Type(() => SustainabilityInput)
  sustainabilityInfo?: SustainabilityInput;
}

export class UpdateProductDto extends PartialType(CreateProductDto) {}

export class ProductQueryDto {
  @ApiPropertyOptional({
    description:
      'Matches name, style code, any variant SKU or GTIN, or brand name',
  })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  search?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  brandId?: string;

  @ApiPropertyOptional({ enum: ProductCategory, enumName: 'ProductCategory' })
  @IsOptional()
  @IsEnum(ProductCategory)
  category?: ProductCategory;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}
