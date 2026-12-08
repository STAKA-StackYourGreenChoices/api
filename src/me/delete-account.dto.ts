import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

/** The service enforces exactly one complete confirmation method. */
export class DeleteAccountDto {
  @ApiPropertyOptional({ description: 'Current password; omit when using OTP' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password?: string;

  @ApiPropertyOptional({
    description: 'SIGN_IN challenge requested for your verified phone',
  })
  @IsOptional()
  @IsUUID()
  challengeId?: string;

  @ApiPropertyOptional({ pattern: '^\\d{6}$' })
  @IsOptional()
  @Matches(/^\d{6}$/)
  code?: string;
}
