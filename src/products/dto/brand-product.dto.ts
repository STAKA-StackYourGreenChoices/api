import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PartialType,
} from '@nestjs/swagger';
import { IsOptional, IsString, Length } from 'class-validator';
import { CreateProductDto, ProductQueryDto } from './product-input.dto';

/** A brand creates products for itself; the brand comes from the URL. */
export class BrandProductInputDto extends OmitType(CreateProductDto, [
  'brandId',
] as const) {}

export class UpdateBrandProductDto extends PartialType(BrandProductInputDto) {}

export class BrandProductQueryDto extends OmitType(ProductQueryDto, [
  'brandId',
] as const) {}

export class AliasInputDto {
  @ApiProperty({ example: 'MYN-889911', maxLength: 64 })
  @IsString()
  @Length(1, 64)
  code!: string;

  @ApiPropertyOptional({ example: 'Myntra', maxLength: 60 })
  @IsOptional()
  @IsString()
  @Length(1, 60)
  source?: string;
}

export class HideProductDto {
  @ApiPropertyOptional({
    example: 'Misleading sustainability claims',
    maxLength: 500,
    description: 'Kept in the audit log',
  })
  @IsOptional()
  @IsString()
  @Length(3, 500)
  reason?: string;
}
