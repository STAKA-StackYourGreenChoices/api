import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Role, Status } from '../../../generated/prisma';

export class UserResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ type: String, example: 'user@example.com', nullable: true })
  email!: string | null;

  @ApiProperty({ example: 'Alex Morgan' })
  name!: string;

  @ApiPropertyOptional({ example: '+15551234567', nullable: true })
  phone!: string | null;

  @ApiProperty()
  phoneVerified!: boolean;

  @ApiPropertyOptional({
    description:
      'Whether password sign-in is configured; included in auth responses',
  })
  hasPassword?: boolean;

  @ApiProperty({ enum: Role })
  role!: Role;

  @ApiProperty({ enum: Status })
  status!: Status;

  @ApiPropertyOptional({ nullable: true })
  profileBio!: string | null;

  @ApiPropertyOptional({ nullable: true })
  profileAvatarUrl!: string | null;

  @ApiProperty()
  emailVerified!: boolean;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty()
  updatedAt!: Date;
}
