import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsString, Length } from 'class-validator';

/** The card owner is always the signed-in user, never a field in the body. */
export class CreateDigitalCardDto {
  @ApiProperty({
    example: '0614141000418',
    description:
      'GTIN from the scanned barcode: 8, 12, 13 or 14 digits with a valid check digit',
  })
  @IsString()
  @Length(1, 32)
  gtin!: string;
}

export class UpdateDigitalCardDto {
  @ApiProperty({
    description: 'Show this piece in your public wardrobe (when verified)',
  })
  // Keep the raw JSON value: implicit conversion would turn "no" into true.
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj.showInWardrobe)
  @IsBoolean()
  showInWardrobe!: boolean;
}
