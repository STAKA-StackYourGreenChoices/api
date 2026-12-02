import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
} from 'class-validator';
import { BrandMemberRole } from '../../generated/prisma';
export class ApplicationDto {
  @ApiProperty() @IsString() @Length(1, 100) @Matches(/\S/) name!: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(0, 1000)
  description?: string;
  @ApiProperty()
  @IsString()
  @Length(1, 100)
  @Matches(/\S/)
  contactName!: string;
  @ApiProperty() @IsEmail() contactEmail!: string;
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^\+[1-9]\d{7,14}$/)
  contactPhone?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ protocols: ['https', 'http'], require_protocol: true })
  websiteUrl?: string;
}
export class BrandProfileDto extends PartialType(ApplicationDto, {
  skipNullProperties: false,
}) {}
export class ReviewBrandDto {
  @ApiProperty({ enum: ['approve', 'reject', 'suspend', 'reinstate'] })
  @IsEnum({
    approve: 'approve',
    reject: 'reject',
    suspend: 'suspend',
    reinstate: 'reinstate',
  })
  action!: 'approve' | 'reject' | 'suspend' | 'reinstate';
  @ApiProperty() @IsString() @Length(3, 500) reason!: string;
}
export class InviteBrandDto {
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^\+[1-9]\d{7,14}$/)
  phone?: string;
  @ApiProperty({ enum: BrandMemberRole })
  @IsEnum(BrandMemberRole)
  role!: BrandMemberRole;
}
export class AcceptBrandInviteDto {
  @ApiProperty() @IsString() @Matches(/^[a-f0-9]{64}$/) token!: string;
}
