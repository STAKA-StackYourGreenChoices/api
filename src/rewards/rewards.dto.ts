import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import { RewardStatus } from '../../generated/prisma';

export class RewardInputDto {
  @ApiProperty({ example: '₹500 off your next order', maxLength: 120 })
  @IsString()
  @Length(3, 120)
  title!: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @Length(0, 2000)
  description?: string;

  @ApiPropertyOptional({ example: 'https://example.com/reward.jpg' })
  @IsOptional()
  @IsUrl({ protocols: ['https', 'http'], require_protocol: true })
  imageUrl?: string;

  @ApiPropertyOptional({
    maxLength: 2000,
    example: 'Valid on orders over ₹1,500 at terra.example',
  })
  @IsOptional()
  @IsString()
  @Length(0, 2000)
  terms?: string;

  @ApiProperty({ example: 500, minimum: 1, maximum: 1000000 })
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  pointsCost!: number;

  @ApiPropertyOptional({
    enum: RewardStatus,
    enumName: 'RewardStatus',
    default: RewardStatus.DRAFT,
  })
  @IsOptional()
  @IsEnum(RewardStatus)
  status?: RewardStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  startsAt?: Date;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  endsAt?: Date;

  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  maxPerUser?: number;
}

export class UpdateRewardDto extends PartialType(RewardInputDto) {}

export class RewardStockDto {
  @ApiProperty() total!: number;
  @ApiProperty() available!: number;
  @ApiProperty() redeemed!: number;
  @ApiProperty() expired!: number;
}

export class RewardBrandDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiPropertyOptional() logoUrl?: string;
  @ApiPropertyOptional() websiteUrl?: string;
}

/** What shoppers see. */
export class RewardDto {
  @ApiProperty() id!: string;
  @ApiProperty() title!: string;
  @ApiPropertyOptional() description?: string;
  @ApiPropertyOptional() imageUrl?: string;
  @ApiPropertyOptional() terms?: string;
  @ApiProperty() pointsCost!: number;
  @ApiPropertyOptional() startsAt?: Date;
  @ApiPropertyOptional() endsAt?: Date;
  @ApiProperty() maxPerUser!: number;
  @ApiProperty({ type: () => RewardBrandDto }) brand!: RewardBrandDto;
  @ApiProperty({ description: 'At least one unexpired code is left' })
  inStock!: boolean;
}

/** What the brand team and STAKA admins see. */
export class ManagedRewardDto extends RewardDto {
  @ApiProperty({ enum: RewardStatus, enumName: 'RewardStatus' })
  status!: RewardStatus;
  @ApiPropertyOptional({ description: 'Set when STAKA switched it off' })
  disabledAt?: Date;
  @ApiPropertyOptional() disabledReason?: string;
  @ApiProperty({ type: () => RewardStockDto }) stock!: RewardStockDto;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

export class RewardStatsDto {
  @ApiProperty({ type: () => RewardStockDto }) stock!: RewardStockDto;
  @ApiProperty() redemptions!: number;
  @ApiProperty() redemptionsLast30Days!: number;
  @ApiProperty() pointsSpent!: number;
  @ApiProperty({ description: 'Different shoppers who redeemed it' })
  uniqueShoppers!: number;
}

export class CodeUploadErrorDto {
  @ApiProperty({ description: 'Line in the file (the header is line 1)' })
  row!: number;
  @ApiProperty() message!: string;
}

export class CodeUploadReportDto {
  @ApiProperty() added!: number;
  @ApiProperty({ description: 'Codes already on this reward, skipped' })
  duplicates!: number;
  @ApiProperty({ type: [CodeUploadErrorDto] }) errors!: CodeUploadErrorDto[];
}

export class DeactivateRewardDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class AdminRewardQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  brandId?: string;

  @ApiPropertyOptional({ enum: RewardStatus, enumName: 'RewardStatus' })
  @IsOptional()
  @IsEnum(RewardStatus)
  status?: RewardStatus;
}

export class RedemptionDto {
  @ApiProperty() id!: string;
  @ApiProperty({ type: () => RewardDto }) reward!: RewardDto;
  @ApiProperty({ example: 'TERRA-500-X9K2', description: 'The voucher code' })
  code!: string;
  @ApiPropertyOptional() expiresAt?: Date;
  @ApiProperty() pointsSpent!: number;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ description: 'Your balance after this redemption' })
  balance!: number;
}
