import { BadRequestException, Injectable } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { parse } from 'csv-parse/sync';
import { Prisma, ProductCategory } from '../../generated/prisma';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeGtin } from './gtin';
import { sustainabilityData } from './products.service';

export const IMPORT_COLUMNS = [
  'gtin',
  'sku',
  'name',
  'brandName',
  'style_code',
  'size',
  'colour',
  'category',
  'description',
  'imageUrl',
  'carbonScoreGrams',
  'recyclabilityPercent',
  'verified',
  'certifierName',
] as const;

const REQUIRED_COLUMNS = ['gtin', 'sku', 'name', 'brandName'] as const;
const MAX_ROWS = 5000;

export const IMPORT_TEMPLATE =
  IMPORT_COLUMNS.join(',') +
  '\n' +
  '0614141000418,TT-TEE-01-S,Organic Cotton Tee,GreenCo,TT-TEE-01,S,Forest green,TOPS,Soft tee made from 100% organic cotton,https://example.com/tee.jpg,2100,80,true,Global Organic Textile Standard\n' +
  '4006381333931,TT-TEE-01-M,Organic Cotton Tee,GreenCo,TT-TEE-01,M,Forest green,TOPS,,,,,,\n';

type Column = (typeof IMPORT_COLUMNS)[number];
type RawRow = Partial<Record<Column, string>>;

export class ImportRowErrorDto {
  @ApiProperty({
    description: 'Line number in the file (the header is line 1)',
  })
  row!: number;

  @ApiPropertyOptional() gtin?: string;
  @ApiProperty({ type: [String] }) messages!: string[];
}

export enum ImportAction {
  CREATE = 'CREATE',
  UPDATE = 'UPDATE',
}

/** One product (style) the file creates or updates, with its rows grouped. */
export class ImportProductDto {
  @ApiProperty({ enum: ImportAction, enumName: 'ImportAction' })
  action!: ImportAction;

  @ApiPropertyOptional({ description: 'Absent when the row had no style_code' })
  styleCode?: string;

  @ApiProperty() name!: string;
  @ApiProperty() brandName!: string;
  @ApiPropertyOptional({ enum: ProductCategory, enumName: 'ProductCategory' })
  category?: ProductCategory;

  @ApiProperty({
    type: [Number],
    description: 'Lines of the file it came from',
  })
  rows!: number[];

  @ApiProperty({ description: 'Variants in the file for this product' })
  variants!: number;

  @ApiProperty({ description: 'How many of those variants are new' })
  newVariants!: number;
}

export class ImportReportDto {
  @ApiProperty({ description: 'True when nothing was saved (preview only)' })
  dryRun!: boolean;

  @ApiProperty() totalRows!: number;
  @ApiProperty({ description: 'Products created' }) created!: number;
  @ApiProperty({ description: 'Products updated' }) updated!: number;
  @ApiProperty() variantsCreated!: number;
  @ApiProperty() variantsUpdated!: number;
  @ApiProperty({ description: 'Rows skipped because of errors' })
  failed!: number;

  @ApiProperty({
    type: [String],
    description: 'Brands that did not exist and were (or would be) created',
  })
  brandsCreated!: string[];

  @ApiProperty({
    type: [ImportProductDto],
    description: 'What each product will look like, grouped by style code',
  })
  products!: ImportProductDto[];

  @ApiProperty({ type: [ImportRowErrorDto] }) errors!: ImportRowErrorDto[];
}

/** Limits an import to one brand (the brand portal). */
export interface ImportScope {
  brandId: string;
  brandName: string;
}

interface ValidRow {
  line: number;
  gtin: string;
  sku: string;
  name: string;
  brandName: string;
  styleCode: string | null;
  size: string | null;
  colour: string | null;
  category: ProductCategory | null;
  description: string | null;
  imageUrl: string | null;
  sustainability: ReturnType<typeof sustainabilityData> | null;
}

interface Group {
  key: string;
  rows: ValidRow[];
  /** Set when the product already exists. */
  productId?: string;
  productBrandId?: string;
  hasPrimary: boolean;
}

const CATEGORY_NAMES = new Map(
  Object.values(ProductCategory).map((value) => [value.toLowerCase(), value]),
);

/** Accepts `TOPS`, `tops` or `Tops`; empty means no category. */
export function parseCategory(raw: string): ProductCategory | null | false {
  const value = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '');
  if (!value) return null;
  return CATEGORY_NAMES.get(value) ?? false;
}

/**
 * Bulk create/update of products from CSV.
 *
 * Rows that share a `style_code` are one product with one variant per row;
 * a row without one is its own product, matched on GTIN as before. Every
 * row is validated on its own. Valid rows are written in one transaction;
 * invalid rows are skipped and reported with their line number, so the
 * uploader can fix just those lines and re-upload. Unknown brand names are
 * created on the fly, except in a brand-scoped import.
 */
@Injectable()
export class ProductImportService {
  constructor(private readonly prisma: PrismaService) {}

  async import(
    file: Buffer,
    dryRun: boolean,
    scope?: ImportScope,
  ): Promise<ImportReportDto> {
    const rows = this.parse(file);
    const errors: ImportRowErrorDto[] = [];
    const fail = (row: number, gtin: string | undefined, messages: string[]) =>
      errors.push({ row, gtin, messages });

    // 1. Each row on its own, then codes repeated inside the file.
    const valid: ValidRow[] = [];
    const seenGtins = new Map<string, number>();
    const seenSkus = new Map<string, number>();
    rows.forEach((raw, index) => {
      const line = index + 2;
      const result = this.validateRow(raw, scope);
      if ('messages' in result) {
        fail(line, raw.gtin?.trim() || undefined, result.messages);
        return;
      }
      const messages: string[] = [];
      const gtinLine = seenGtins.get(result.gtin);
      if (gtinLine) messages.push(`GTIN repeats line ${gtinLine} of this file`);
      const skuLine = seenSkus.get(result.sku.toLowerCase());
      if (skuLine) messages.push(`SKU repeats line ${skuLine} of this file`);
      if (messages.length) {
        fail(line, result.gtin, messages);
        return;
      }
      seenGtins.set(result.gtin, line);
      seenSkus.set(result.sku.toLowerCase(), line);
      valid.push({ ...result, line });
    });

    // 2. Group rows into products.
    const groups = new Map<string, Group>();
    for (const row of valid) {
      const key = row.styleCode ? `style:${row.styleCode}` : `gtin:${row.gtin}`;
      const group = groups.get(key);
      if (!group) {
        groups.set(key, { key, rows: [row], hasPrimary: false });
        continue;
      }
      const first = group.rows[0];
      if (first.brandName !== row.brandName) {
        fail(row.line, row.gtin, [
          `brandName differs from line ${first.line}, which has the same style_code`,
        ]);
        continue;
      }
      group.rows.push(row);
    }

    // 3. What already exists: products by style code, variants by GTIN/SKU.
    const allGtins = valid.map((r) => r.gtin);
    const allSkus = valid.map((r) => r.sku);
    const styleCodes = [
      ...new Set(valid.flatMap((r) => (r.styleCode ? [r.styleCode] : []))),
    ];
    const [byStyle, variants, legacyProducts, aliases, brands] =
      await Promise.all([
        this.prisma.product.findMany({
          where: { styleCode: { in: styleCodes } },
          select: {
            id: true,
            styleCode: true,
            brandId: true,
            variants: { where: { isPrimary: true }, select: { id: true } },
          },
        }),
        this.prisma.productVariant.findMany({
          where: {
            OR: [
              { gtin: { in: allGtins } },
              { sku: { in: allSkus, mode: 'insensitive' } },
            ],
          },
          select: {
            gtin: true,
            sku: true,
            isPrimary: true,
            product: {
              select: { id: true, brandId: true, styleCode: true, name: true },
            },
          },
        }),
        this.prisma.product.findMany({
          where: { gtin: { in: allGtins }, variants: { none: {} } },
          select: { id: true, gtin: true, brandId: true },
        }),
        this.prisma.skuAlias.findMany({
          where: { code: { in: allSkus, mode: 'insensitive' } },
          select: {
            code: true,
            variant: {
              select: { product: { select: { id: true, name: true } } },
            },
          },
        }),
        scope
          ? Promise.resolve([{ id: scope.brandId, name: scope.brandName }])
          : this.prisma.brand.findMany({
              where: {
                name: { in: [...new Set(valid.map((r) => r.brandName))] },
              },
              select: { id: true, name: true },
            }),
      ]);
    const styleOwner = new Map(byStyle.map((p) => [p.styleCode!, p]));
    const variantByGtin = new Map(variants.map((v) => [v.gtin, v]));
    const variantBySku = new Map(variants.map((v) => [v.sku.toLowerCase(), v]));
    const legacyByGtin = new Map(legacyProducts.map((p) => [p.gtin, p]));
    const aliasOwner = new Map(
      aliases.map((a) => [a.code.toLowerCase(), a.variant.product]),
    );

    // 4. Match groups to products and drop rows whose codes belong elsewhere.
    const plans: Group[] = [];
    for (const group of groups.values()) {
      const style = group.rows[0].styleCode;
      const existing = style ? styleOwner.get(style) : undefined;
      if (existing) {
        group.productId = existing.id;
        group.productBrandId = existing.brandId;
        group.hasPrimary = existing.variants.length > 0;
      }

      group.rows = group.rows.filter((row) => {
        const variant = variantByGtin.get(row.gtin);
        const legacy = legacyByGtin.get(row.gtin);
        const owner = variant?.product.id ?? legacy?.id;
        if (owner) {
          if (!group.productId) {
            group.productId = owner;
            group.productBrandId = variant?.product.brandId ?? legacy?.brandId;
            group.hasPrimary = Boolean(variant);
          } else if (group.productId !== owner) {
            fail(row.line, row.gtin, [
              `GTIN ${row.gtin} belongs to "${variant?.product.name ?? 'another product'}"; it can't move to style ${style ?? 'of this row'}`,
            ]);
            return false;
          }
        }
        const skuVariant = variantBySku.get(row.sku.toLowerCase());
        if (skuVariant && skuVariant.gtin !== row.gtin) {
          fail(row.line, row.gtin, [
            `SKU ${row.sku} already belongs to the variant with GTIN ${skuVariant.gtin}`,
          ]);
          return false;
        }
        const aliasProduct = aliasOwner.get(row.sku.toLowerCase());
        if (aliasProduct && aliasProduct.id !== group.productId) {
          fail(row.line, row.gtin, [
            `SKU ${row.sku} is a shop code of "${aliasProduct.name}"`,
          ]);
          return false;
        }
        return true;
      });

      if (
        scope &&
        group.productBrandId &&
        group.productBrandId !== scope.brandId
      ) {
        for (const row of group.rows) {
          fail(row.line, row.gtin, [
            'This product belongs to another brand on STAKA',
          ]);
        }
        continue;
      }
      if (group.rows.length) plans.push(group);
    }

    const brandIds = new Map(brands.map((b) => [b.name, b.id]));
    const brandsCreated = [
      ...new Set(
        plans
          .filter((g) => !g.productId)
          .map((g) => g.rows[0].brandName)
          .filter((name) => !brandIds.has(name)),
      ),
    ];

    const products: ImportProductDto[] = plans.map((group) => {
      const first = group.rows[0];
      return {
        action: group.productId ? ImportAction.UPDATE : ImportAction.CREATE,
        styleCode: first.styleCode ?? undefined,
        name: first.name,
        brandName: first.brandName,
        category: first.category ?? undefined,
        rows: group.rows.map((r) => r.line),
        variants: group.rows.length,
        newVariants: group.rows.filter((r) => !variantByGtin.has(r.gtin))
          .length,
      };
    });
    errors.sort((a, b) => a.row - b.row);
    const variantsCreated = products.reduce((n, p) => n + p.newVariants, 0);
    const variantsWritten = plans.reduce((n, g) => n + g.rows.length, 0);

    const report: ImportReportDto = {
      dryRun,
      totalRows: rows.length,
      created: products.filter((p) => p.action === ImportAction.CREATE).length,
      updated: products.filter((p) => p.action === ImportAction.UPDATE).length,
      variantsCreated,
      variantsUpdated: variantsWritten - variantsCreated,
      failed: new Set(errors.map((e) => e.row)).size,
      brandsCreated,
      products,
      errors,
    };
    if (dryRun || plans.length === 0) return report;

    await this.prisma.$transaction(
      async (tx) => {
        for (const name of brandsCreated) {
          const brand = await tx.brand.create({
            data: { name, status: 'ACTIVE' },
            select: { id: true },
          });
          brandIds.set(name, brand.id);
        }
        for (const group of plans) {
          await this.writeGroup(tx, group, brandIds);
        }
      },
      { timeout: 120_000 },
    );

    return report;
  }

  private async writeGroup(
    tx: Prisma.TransactionClient,
    group: Group,
    brandIds: Map<string, string>,
  ) {
    const first = group.rows[0];
    const info = group.rows.find((r) => r.sustainability)?.sustainability;
    const fields = {
      name: first.name,
      description: first.description,
      imageUrl: first.imageUrl,
      category: first.category,
      styleCode: first.styleCode,
    };

    let productId = group.productId;
    if (!productId) {
      const created = await tx.product.create({
        data: {
          ...fields,
          gtin: first.gtin,
          sku: first.sku,
          brandId: brandIds.get(first.brandName)!,
          ...(info ? { sustainabilityInfo: { create: info } } : {}),
        },
        select: { id: true },
      });
      productId = created.id;
    } else {
      await tx.product.update({
        where: { id: productId },
        data: {
          ...fields,
          // A row without these keeps what the product already has.
          description: first.description ?? undefined,
          imageUrl: first.imageUrl ?? undefined,
          category: first.category ?? undefined,
          styleCode: first.styleCode ?? undefined,
          ...(info
            ? { sustainabilityInfo: { upsert: { create: info, update: info } } }
            : {}),
        },
      });
    }

    let hasPrimary = group.hasPrimary;
    for (const row of group.rows) {
      const isPrimary = !hasPrimary;
      hasPrimary = true;
      await tx.productVariant.upsert({
        where: { gtin: row.gtin },
        create: {
          productId,
          gtin: row.gtin,
          sku: row.sku,
          size: row.size,
          colour: row.colour,
          isPrimary,
        },
        update: { sku: row.sku, size: row.size, colour: row.colour },
      });
      // Keep the product's own gtin/sku pointing at its primary variant.
      if (isPrimary) {
        await tx.product.update({
          where: { id: productId },
          data: { gtin: row.gtin, sku: row.sku },
        });
      }
    }
    if (group.productId) {
      const primary = await tx.productVariant.findFirst({
        where: { productId, isPrimary: true },
        select: { gtin: true, sku: true },
      });
      if (primary) {
        await tx.product.update({ where: { id: productId }, data: primary });
      }
    }
  }

  private parse(file: Buffer): RawRow[] {
    let records: Record<string, string>[];
    try {
      records = parse(file, {
        columns: (header: string[]) => header.map((name) => name.trim()),
        bom: true,
        skip_empty_lines: true,
        trim: true,
      });
    } catch (error) {
      throw new BadRequestException(
        `Could not read the CSV: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }

    if (records.length === 0) {
      throw new BadRequestException('The CSV has no product rows');
    }
    if (records.length > MAX_ROWS) {
      throw new BadRequestException(
        `The CSV has ${records.length} rows; the limit is ${MAX_ROWS} per upload`,
      );
    }

    const headers = Object.keys(records[0]);
    const missing = REQUIRED_COLUMNS.filter(
      (column) => !headers.includes(column),
    );
    if (missing.length) {
      throw new BadRequestException(
        `Missing required column(s): ${missing.join(', ')}. Download the template for the expected header.`,
      );
    }
    return records;
  }

  private validateRow(
    raw: RawRow,
    scope?: ImportScope,
  ): Omit<ValidRow, 'line'> | { messages: string[] } {
    const messages: string[] = [];
    const text = (column: Column) => raw[column]?.trim() ?? '';

    const gtinResult = normalizeGtin(text('gtin'));
    if (!gtinResult.ok) messages.push(`gtin: ${gtinResult.reason}`);

    const sku = text('sku');
    if (!sku) messages.push('sku is required');
    else if (sku.length > 64)
      messages.push('sku must be at most 64 characters');

    const name = text('name');
    if (!name) messages.push('name is required');
    else if (name.length > 200)
      messages.push('name must be at most 200 characters');

    const brandName = text('brandName');
    if (!brandName) messages.push('brandName is required');
    else if (brandName.length > 100)
      messages.push('brandName must be at most 100 characters');
    else if (scope && brandName !== scope.brandName)
      messages.push(`brandName must be "${scope.brandName}"`);

    const styleCode = text('style_code');
    if (styleCode.length > 64)
      messages.push('style_code must be at most 64 characters');
    const size = text('size');
    if (size.length > 30) messages.push('size must be at most 30 characters');
    const colour = text('colour');
    if (colour.length > 50)
      messages.push('colour must be at most 50 characters');

    const category = parseCategory(text('category'));
    if (category === false) {
      messages.push(
        `category must be one of: ${Object.values(ProductCategory).join(', ')}`,
      );
    }

    const description = text('description');
    if (description.length > 2000)
      messages.push('description must be at most 2000 characters');

    const imageUrl = text('imageUrl');
    if (imageUrl && !/^https?:\/\/\S+$/i.test(imageUrl)) {
      messages.push('imageUrl must start with http:// or https://');
    }

    // Sustainability figures are all-or-nothing: either both numbers, or none.
    const carbon = text('carbonScoreGrams');
    const recyclability = text('recyclabilityPercent');
    let sustainability: ValidRow['sustainability'] = null;
    if (carbon || recyclability) {
      const carbonValue = Number(carbon);
      const recyclabilityValue = Number(recyclability);
      const verified = this.parseBoolean(text('verified'));
      if (!carbon || !Number.isInteger(carbonValue) || carbonValue < 0) {
        messages.push('carbonScoreGrams must be a whole number of 0 or more');
      }
      if (
        !recyclability ||
        !Number.isInteger(recyclabilityValue) ||
        recyclabilityValue < 0 ||
        recyclabilityValue > 100
      ) {
        messages.push(
          'recyclabilityPercent must be a whole number from 0 to 100',
        );
      }
      if (verified === null) {
        messages.push('verified must be true or false');
      }
      if (messages.length === 0 && verified !== null) {
        sustainability = sustainabilityData({
          carbonScoreGrams: carbonValue,
          recyclabilityPercent: recyclabilityValue,
          verified,
          certifierName: text('certifierName') || undefined,
        });
      }
    }

    if (messages.length || !gtinResult.ok || category === false) {
      return { messages };
    }
    return {
      gtin: gtinResult.gtin,
      sku,
      name,
      brandName,
      styleCode: styleCode || null,
      size: size || null,
      colour: colour || null,
      category,
      description: description || null,
      imageUrl: imageUrl || null,
      sustainability,
    };
  }

  /** Empty means "not verified"; anything unrecognised is an error. */
  private parseBoolean(value: string): boolean | null {
    const lower = value.toLowerCase();
    if (['', 'false', 'no', '0', 'n'].includes(lower)) return false;
    if (['true', 'yes', '1', 'y'].includes(lower)) return true;
    return null;
  }
}
