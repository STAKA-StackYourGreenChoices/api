import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma';
import { PrismaService } from '../prisma/prisma.service';
import {
  ProductDto,
  ProductLookupDto,
  ProductPageDto,
} from './dto/product.dto';
import {
  CreateProductDto,
  ProductQueryDto,
  SustainabilityInput,
  UpdateProductDto,
} from './dto/product-input.dto';
import { normalizeGtin } from './gtin';
import {
  presentProduct,
  presentVariant,
  productInclude,
} from './product.presenter';
import {
  assertCodesFree,
  draftVariants,
  VariantDraft,
  VariantInputLike,
} from './variants';

/**
 * Normalises sustainability input so the stored record is always consistent:
 * verified figures carry a date, unverified ones carry no date or certifier.
 */
export function sustainabilityData(input: SustainabilityInput) {
  return {
    carbonScoreGrams: input.carbonScoreGrams,
    recyclabilityPercent: input.recyclabilityPercent,
    verified: input.verified,
    verifiedAt: input.verified ? (input.verifiedAt ?? new Date()) : null,
    certifierName: input.verified ? (input.certifierName ?? null) : null,
  };
}

const variantCreate = (draft: VariantDraft, isPrimary: boolean) => ({
  gtin: draft.gtin,
  sku: draft.sku,
  size: draft.size,
  colour: draft.colour,
  isPrimary,
  aliases: { create: draft.aliases.map((code) => ({ code })) },
});

@Injectable()
export class ProductsService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(
    query: ProductQueryDto,
    scope: Prisma.ProductWhereInput = {},
  ): Promise<ProductPageDto> {
    const search = query.search?.trim();
    const gtinSearch = search ? normalizeGtin(search) : undefined;
    const where: Prisma.ProductWhereInput = {
      ...scope,
      ...(query.brandId ? { brandId: query.brandId } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { styleCode: { contains: search, mode: 'insensitive' } },
              {
                variants: {
                  some: {
                    OR: [
                      { sku: { contains: search, mode: 'insensitive' } },
                      { gtin: { contains: search } },
                      ...(gtinSearch?.ok ? [{ gtin: gtinSearch.gtin }] : []),
                    ],
                  },
                },
              },
              { sku: { contains: search, mode: 'insensitive' } },
              { gtin: { contains: search } },
              { brand: { name: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        include: productInclude,
        orderBy: { updatedAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.product.count({ where }),
    ]);

    return {
      items: items.map(presentProduct),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async findById(
    id: string,
    scope: Prisma.ProductWhereInput = {},
  ): Promise<ProductDto> {
    const product = await this.prisma.product.findFirst({
      where: { ...scope, id },
      include: productInclude,
    });
    if (!product) throw new NotFoundException(`Product ${id} not found`);
    return presentProduct(product);
  }

  /**
   * Barcode lookup. Any variant's GTIN finds its product; `matchedVariant`
   * says which size/colour was scanned.
   */
  async findByGtin(
    rawGtin: string,
    options: { includeHidden?: boolean } = {},
  ): Promise<ProductLookupDto> {
    const gtin = this.requireGtin(rawGtin);
    const variant = await this.prisma.productVariant.findUnique({
      where: { gtin },
      select: { id: true, product: { include: productInclude } },
    });
    if (variant && (options.includeHidden || !variant.product.hidden)) {
      return this.lookup(variant.product, variant.id);
    }

    // Products written before variants existed (or straight to the table).
    const product = variant
      ? null
      : await this.prisma.product.findUnique({
          where: { gtin },
          include: productInclude,
        });
    if (!product || (product.hidden && !options.includeHidden)) {
      throw new NotFoundException(`Product with gtin ${gtin} not found`);
    }
    return this.lookup(product, product.variants[0]?.id);
  }

  /** Any variant's SKU, or another shop's code for it, finds the product. */
  async findBySku(
    rawSku: string,
    options: { includeHidden?: boolean } = {},
  ): Promise<ProductLookupDto> {
    const sku = rawSku.trim();
    const hiddenFilter = options.includeHidden ? {} : { hidden: false };
    const variant = await this.prisma.productVariant.findFirst({
      where: {
        product: hiddenFilter,
        OR: [
          { sku: { equals: sku, mode: 'insensitive' } },
          { aliases: { some: { code: { equals: sku, mode: 'insensitive' } } } },
        ],
      },
      select: { id: true, product: { include: productInclude } },
    });
    if (variant) return this.lookup(variant.product, variant.id);

    const product = await this.prisma.product.findFirst({
      where: { sku, ...hiddenFilter },
      include: productInclude,
    });
    if (!product) {
      throw new NotFoundException(`Product with sku ${sku} not found`);
    }
    return this.lookup(product, product.variants[0]?.id);
  }

  async create(
    dto: Omit<CreateProductDto, 'brandId'> & { brandId?: string },
    options: { brandId?: string } = {},
  ): Promise<ProductDto> {
    const brandId = options.brandId ?? dto.brandId;
    if (!brandId) throw new BadRequestException('brandId is required');
    if (!options.brandId) await this.requireBrand(brandId);
    this.requireCertifier(dto.sustainabilityInfo);
    const drafts = draftVariants(this.variantInputs(dto));

    try {
      const product = await this.prisma.$transaction(async (tx) => {
        await assertCodesFree(tx, drafts);
        const [primary, ...rest] = drafts;
        return tx.product.create({
          data: {
            gtin: primary.gtin,
            sku: primary.sku,
            name: dto.name.trim(),
            description: dto.description,
            imageUrl: dto.imageUrl,
            category: dto.category,
            styleCode: dto.styleCode?.trim() || null,
            brandId,
            variants: {
              create: [
                variantCreate(primary, true),
                ...rest.map((draft) => variantCreate(draft, false)),
              ],
            },
            ...(dto.sustainabilityInfo
              ? {
                  sustainabilityInfo: {
                    create: sustainabilityData(dto.sustainabilityInfo),
                  },
                }
              : {}),
          },
          include: productInclude,
        });
      });
      return presentProduct(product);
    } catch (error) {
      throw this.mapConflict(error);
    }
  }

  async update(
    id: string,
    dto: UpdateProductDto,
    scope: Prisma.ProductWhereInput = {},
  ): Promise<ProductDto> {
    const current = await this.prisma.product.findFirst({
      where: { ...scope, id },
      include: productInclude,
    });
    if (!current) throw new NotFoundException(`Product ${id} not found`);
    if (dto.brandId && !scope.brandId) await this.requireBrand(dto.brandId);
    if (dto.brandId && scope.brandId && dto.brandId !== scope.brandId) {
      throw new BadRequestException("A product can't move to another brand");
    }

    this.requireCertifier(dto.sustainabilityInfo);
    const drafts = this.updatedVariants(dto, current);
    const info = dto.sustainabilityInfo
      ? sustainabilityData(dto.sustainabilityInfo)
      : undefined;

    try {
      const product = await this.prisma.$transaction(async (tx) => {
        if (drafts) {
          await assertCodesFree(tx, drafts, id);
          await this.replaceVariants(tx, id, current.variants, drafts);
        }
        return tx.product.update({
          where: { id },
          data: {
            ...(drafts ? { gtin: drafts[0].gtin, sku: drafts[0].sku } : {}),
            name: dto.name?.trim(),
            description: dto.description,
            imageUrl: dto.imageUrl,
            category: dto.category,
            styleCode:
              dto.styleCode !== undefined
                ? dto.styleCode.trim() || null
                : undefined,
            brandId: dto.brandId,
            ...(info
              ? {
                  sustainabilityInfo: {
                    upsert: { create: info, update: info },
                  },
                }
              : {}),
          },
          include: productInclude,
        });
      });
      return presentProduct(product);
    } catch (error) {
      throw this.mapConflict(error);
    }
  }

  /** Products that users already hold cards for can't be deleted. */
  async remove(
    id: string,
    scope: Prisma.ProductWhereInput = {},
  ): Promise<void> {
    await this.findById(id, scope);
    const cards = await this.prisma.digitalCard.count({
      where: { productId: id },
    });
    if (cards > 0) {
      throw new ConflictException(
        `${cards} user card(s) reference this product, so it can't be deleted`,
      );
    }
    await this.prisma.product.delete({ where: { id } });
  }

  private lookup(
    product: Prisma.ProductGetPayload<{ include: typeof productInclude }>,
    variantId?: string,
  ): ProductLookupDto {
    const matched = product.variants.find((v) => v.id === variantId);
    return {
      ...presentProduct(product),
      matchedVariant: matched ? presentVariant(matched) : undefined,
    };
  }

  /** `variants`, or the one-variant shortcut of top-level gtin + sku. */
  private variantInputs(
    dto: Pick<CreateProductDto, 'variants' | 'gtin' | 'sku'>,
  ): VariantInputLike[] {
    if (dto.variants?.length) {
      if (dto.gtin || dto.sku) {
        throw new BadRequestException(
          'Send either gtin and sku, or variants, not both',
        );
      }
      return dto.variants;
    }
    if (!dto.gtin || !dto.sku) {
      throw new BadRequestException(
        'Send gtin and sku, or a variants list with at least one variant',
      );
    }
    return [{ gtin: dto.gtin, sku: dto.sku }];
  }

  /** The variant list an update leads to, or undefined when it keeps them. */
  private updatedVariants(
    dto: UpdateProductDto,
    current: Prisma.ProductGetPayload<{ include: typeof productInclude }>,
  ): VariantDraft[] | undefined {
    if (dto.variants?.length) {
      if (dto.gtin || dto.sku) {
        throw new BadRequestException(
          'Send either gtin and sku, or variants, not both',
        );
      }
      const known = new Set(current.variants.map((v) => v.id));
      dto.variants.forEach((variant, index) => {
        if (variant.id && !known.has(variant.id)) {
          throw new BadRequestException(
            `variants.${index}.id is not a variant of this product`,
          );
        }
      });
      return draftVariants(dto.variants);
    }
    if (dto.gtin === undefined && dto.sku === undefined) return undefined;

    // v1 shortcut: changing gtin/sku edits the primary variant only.
    const inputs: VariantInputLike[] = current.variants.map((v, index) => ({
      id: v.id,
      gtin: index === 0 ? (dto.gtin ?? v.gtin) : v.gtin,
      sku: index === 0 ? (dto.sku ?? v.sku) : v.sku,
      size: v.size,
      colour: v.colour,
      aliases: v.aliases.map((a) => a.code),
    }));
    if (inputs.length === 0) {
      inputs.push({
        gtin: dto.gtin ?? current.gtin,
        sku: dto.sku ?? current.sku,
      });
    }
    return draftVariants(inputs);
  }

  /**
   * Makes the stored variants match the drafts: kept ones are updated, new
   * ones created, missing ones deleted. A variant that shoppers have scanned
   * can't be deleted. The first draft becomes the primary variant.
   */
  private async replaceVariants(
    tx: Prisma.TransactionClient,
    productId: string,
    existing: { id: string }[],
    drafts: VariantDraft[],
  ) {
    const kept = new Set(drafts.flatMap((d) => (d.id ? [d.id] : [])));
    const removed = existing.filter((v) => !kept.has(v.id)).map((v) => v.id);

    if (removed.length) {
      const scanned = await tx.digitalCard.count({
        where: { variantId: { in: removed } },
      });
      if (scanned > 0) {
        throw new ConflictException(
          `Shoppers have scanned ${scanned} card(s) from the variant(s) you removed; keep those variants`,
        );
      }
      await tx.productVariant.deleteMany({ where: { id: { in: removed } } });
    }

    // Park kept variants' codes first, so codes can move between variants of
    // this product without tripping the unique indexes mid-update.
    await tx.skuAlias.deleteMany({ where: { variant: { productId } } });
    for (const draft of drafts) {
      if (!draft.id) continue;
      await tx.productVariant.update({
        where: { id: draft.id },
        data: { gtin: `tmp-${draft.id}`, sku: `tmp-${draft.id}` },
      });
    }

    for (const [index, draft] of drafts.entries()) {
      const data = {
        gtin: draft.gtin,
        sku: draft.sku,
        size: draft.size,
        colour: draft.colour,
        isPrimary: index === 0,
        aliases: { create: draft.aliases.map((code) => ({ code })) },
      };
      if (draft.id) {
        await tx.productVariant.update({ where: { id: draft.id }, data });
      } else {
        await tx.productVariant.create({ data: { ...data, productId } });
      }
    }
  }

  /** Hides or shows a product everywhere shoppers look (admins only). */
  async setHidden(id: string, hidden: boolean): Promise<ProductDto> {
    await this.findById(id);
    const product = await this.prisma.product.update({
      where: { id },
      data: { hidden },
      include: productInclude,
    });
    return presentProduct(product);
  }

  /** "Verified" figures always name who verified them. */
  private requireCertifier(info?: SustainabilityInput) {
    if (info?.verified && !info.certifierName?.trim()) {
      throw new BadRequestException(
        'Name the certifier (certifierName) for verified figures',
      );
    }
  }

  private requireGtin(raw: string): string {
    const result = normalizeGtin(raw);
    if (!result.ok) throw new BadRequestException(result.reason);
    return result.gtin;
  }

  private async requireBrand(brandId: string) {
    const brand = await this.prisma.brand.findUnique({
      where: { id: brandId },
      select: { id: true },
    });
    if (!brand)
      throw new BadRequestException(`Brand ${brandId} does not exist`);
  }

  private mapConflict(error: unknown) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      const target = JSON.stringify(error.meta?.target ?? '');
      if (target.includes('styleCode')) {
        return new ConflictException(
          'Another product already uses this style code',
        );
      }
      return new ConflictException(
        target.includes('sku') || target.includes('code')
          ? 'Another product already uses this SKU'
          : 'Another product already uses this GTIN',
      );
    }
    return error;
  }
}
