import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ClaimMethod } from '../../generated/prisma';
import { ProductDto, ProductVariantDto } from '../products/dto/product.dto';
import { SHARE_CHANNELS } from './share-channels';

export class WardrobeShareDto {
  @ApiProperty({
    example: 'k3Jd9QwZp2Lm',
    description: 'Public path: /w/{slug}',
  })
  slug!: string;

  @ApiProperty() createdAt!: Date;
}

export class WardrobeShareStatusDto {
  @ApiPropertyOptional({
    type: () => WardrobeShareDto,
    description: 'Present while the wardrobe is shared',
  })
  share?: WardrobeShareDto;

  @ApiProperty({
    description: 'False until at least one piece is verified',
  })
  canShare!: boolean;

  @ApiProperty({ description: 'Verified pieces' }) verifiedPieces!: number;

  @ApiProperty({
    description: 'Verified pieces that show in the public wardrobe',
  })
  visiblePieces!: number;
}

export class PublicWardrobePieceDto {
  @ApiProperty({ type: () => ProductDto }) product!: ProductDto;

  @ApiPropertyOptional({
    type: () => ProductVariantDto,
    description: 'The size/colour the owner has',
  })
  variant?: ProductVariantDto;

  @ApiProperty() verifiedAt!: Date;
  @ApiPropertyOptional({ enum: ClaimMethod }) verifiedBy?: ClaimMethod;

  @ApiPropertyOptional({
    description: "The piece's own public tag, when the owner shares it too",
  })
  tagSlug?: string;

  @ApiPropertyOptional({
    example: 'https://terra.example',
    description: "The brand's website, for a “Shop” link",
  })
  brandUrl?: string;
}

export class WardrobeTotalsDto {
  @ApiProperty() pieces!: number;
  @ApiProperty() brands!: number;
  @ApiProperty({
    description: 'Pieces whose sustainability figures a third party verified',
  })
  verifiedFigures!: number;
}

/** What anyone with the link sees. Only the owner's first name is public. */
export class PublicWardrobeDto {
  @ApiProperty() slug!: string;
  @ApiProperty({ example: 'Asha' }) ownerFirstName!: string;
  @ApiProperty({ description: 'When this link was created' })
  sharingSince!: Date;
  @ApiProperty({ type: () => WardrobeTotalsDto }) totals!: WardrobeTotalsDto;
  @ApiProperty({
    type: [PublicWardrobePieceDto],
    description: 'Verified pieces the owner shows, newest first',
  })
  pieces!: PublicWardrobePieceDto[];
}

export class ShareChannelDto {
  @ApiProperty({
    enum: SHARE_CHANNELS.map((c) => c.id),
    description: 'Value for the ?ch= query parameter',
  })
  id!: string;
  @ApiProperty({ example: 'WhatsApp' }) label!: string;
}
