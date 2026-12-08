import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BrandMemberRole, BrandStatus } from '../../../generated/prisma';
import { UserResponseDto } from '../../users/dto/user-response.dto';

export class CurrentUserBrandDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;
  @ApiProperty()
  name!: string;
  @ApiProperty({ enum: BrandStatus })
  status!: BrandStatus;
  @ApiProperty({ enum: BrandMemberRole })
  role!: BrandMemberRole;
  @ApiPropertyOptional({ type: String, nullable: true })
  logoUrl!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  websiteUrl!: string | null;
}

export class CurrentUserResponseDto extends UserResponseDto {
  @ApiProperty({
    type: [CurrentUserBrandDto],
    description:
      'Current memberships, including inactive brands; an empty array for shoppers without a team',
  })
  brands!: CurrentUserBrandDto[];
}
