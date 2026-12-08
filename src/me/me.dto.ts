import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsByteLength,
  IsEmail,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class AddEmailDto {
  @ApiProperty({ example: 'user@example.com' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;
}
export class SetPasswordDto {
  @ApiProperty({
    minLength: 8,
    maxLength: 72,
    description:
      'First password only; existing passwords use /auth/change-password',
  })
  @IsString()
  @MinLength(8)
  @IsByteLength(8, 72)
  newPassword!: string;
}
