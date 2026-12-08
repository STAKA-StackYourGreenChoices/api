import { IsEmail, IsOptional, IsString, IsUrl, Length } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateUserDto {
  @ApiPropertyOptional({
    example: 'updated@example.com',
    deprecated: true,
    description:
      'Use POST /me/email. This field is rejected by profile updates.',
  })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ example: 'Alex Morgan' })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  name?: string;

  @ApiPropertyOptional({
    example: '+15551234567',
    deprecated: true,
    description:
      'Use POST /me/phone and /me/phone/verify. This field is rejected by profile updates.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 30)
  phone?: string;

  @ApiPropertyOptional({ example: 'Updated profile bio.' })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  profileBio?: string;

  @ApiPropertyOptional({ example: 'https://example.com/new-avatar.png' })
  @IsOptional()
  @IsUrl()
  profileAvatarUrl?: string;
}
