import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { UserResponseDto } from '../users/dto/user-response.dto';

export class RequestOtpDto {
  @ApiProperty({ example: '+919876543210', pattern: '^\\+[1-9][0-9]{7,14}$' })
  @IsString()
  @Matches(/^\+[1-9][0-9]{7,14}$/)
  phone!: string;
}
export class VerifyCodeDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') challengeId!: string;
  @ApiProperty({ pattern: '^[0-9]{6}$' })
  @IsString()
  @Matches(/^[0-9]{6}$/)
  code!: string;
}
export class VerifyOtpDto extends VerifyCodeDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 100 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name?: string;
}
export class OtpChallengeDto {
  @ApiProperty({ format: 'uuid' }) challengeId!: string;
  @ApiProperty({ example: 300 }) expiresInSeconds!: number;
  @ApiProperty({ example: 30 }) resendInSeconds!: number;
}
export class OtpResultDto {
  @ApiProperty({ enum: ['SIGNED_IN', 'NAME_REQUIRED'] }) result!: string;
  @ApiPropertyOptional() accessToken?: string;
  @ApiPropertyOptional() refreshToken?: string;
  @ApiPropertyOptional({ type: UserResponseDto }) user?: UserResponseDto;
  @ApiPropertyOptional() isNewUser?: boolean;
}
