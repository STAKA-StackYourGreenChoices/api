import { Prisma } from '../../generated/prisma';
import { ProductDto, ProductVariantDto } from './dto/product.dto';

export const variantInclude = {
  aliases: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.ProductVariantInclude;

export type VariantWithAliases = Prisma.ProductVariantGetPayload<{
  include: typeof variantInclude;
}>;

/** The relations every product response needs. */
export const productInclude = {
  brand: true,
  sustainabilityInfo: true,
  variants: {
    include: variantInclude,
    orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }, { sku: 'asc' }],
  },
} satisfies Prisma.ProductInclude;

export type ProductWithRelations = Prisma.ProductGetPayload<{
  include: typeof productInclude;
}>;

export function presentVariant(variant: VariantWithAliases): ProductVariantDto {
  return {
    id: variant.id,
    gtin: variant.gtin,
    sku: variant.sku,
    size: variant.size ?? undefined,
    colour: variant.colour ?? undefined,
    isPrimary: variant.isPrimary,
    aliases: variant.aliases.map((alias) => ({
      id: alias.id,
      code: alias.code,
      source: alias.source ?? undefined,
    })),
  };
}

/** Maps a product row to its public shape (nulls become absent fields). */
export function presentProduct(product: ProductWithRelations): ProductDto {
  const info = product.sustainabilityInfo;
  return {
    id: product.id,
    gtin: product.gtin,
    sku: product.sku,
    name: product.name,
    description: product.description ?? undefined,
    imageUrl: product.imageUrl ?? undefined,
    category: product.category ?? undefined,
    styleCode: product.styleCode ?? undefined,
    brand: {
      id: product.brand.id,
      name: product.brand.name,
      description: product.brand.description ?? undefined,
      logoUrl: product.brand.logoUrl ?? undefined,
    },
    hidden: product.hidden,
    variants: product.variants.map(presentVariant),
    sustainabilityInfo: info
      ? {
          carbonScoreGrams: info.carbonScoreGrams,
          recyclabilityPercent: info.recyclabilityPercent,
          verified: info.verified,
          verifiedAt: info.verifiedAt ?? undefined,
          certifierName: info.certifierName ?? undefined,
          hasCertificate: Boolean(info.certificatePath),
        }
      : undefined,
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
  };
}
