import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma';
import { normalizeGtin } from './gtin';

/** A variant as it will be written: GTIN normalised, text trimmed. */
export interface VariantDraft {
  /** Set when an existing variant is kept. */
  id?: string;
  gtin: string;
  sku: string;
  size: string | null;
  colour: string | null;
  aliases: string[];
}

export interface VariantInputLike {
  id?: string;
  gtin: string;
  sku: string;
  size?: string | null;
  colour?: string | null;
  aliases?: string[];
}

/** Body for 409s: the web form puts the message on the row named by `field`. */
export interface CodeConflict {
  statusCode: 409;
  error: 'Conflict';
  message: string;
  /** e.g. `variants.2.sku` */
  field: string;
  /** The code that clashed, as stored. */
  code: string;
}

export function codeConflict(
  field: string,
  code: string,
  message: string,
): ConflictException {
  const body: CodeConflict = {
    statusCode: 409,
    error: 'Conflict',
    message,
    field,
    code,
  };
  return new ConflictException(body);
}

const blankToNull = (value?: string | null) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

/**
 * Validates and normalises a variant list. Codes repeated inside the list are
 * a 400 that names the row; clashes with other products are checked
 * separately against the database.
 */
export function draftVariants(inputs: VariantInputLike[]): VariantDraft[] {
  if (inputs.length === 0) {
    throw new BadRequestException('A product needs at least one variant');
  }
  const gtins = new Map<string, number>();
  const codes = new Map<string, string>();

  return inputs.map((input, index) => {
    const gtinResult = normalizeGtin(input.gtin);
    if (!gtinResult.ok) {
      throw new BadRequestException(
        `variants.${index}.gtin: ${gtinResult.reason}`,
      );
    }
    const gtin = gtinResult.gtin;
    const sku = input.sku.trim();
    if (!sku) {
      throw new BadRequestException(`variants.${index}.sku is required`);
    }

    const gtinRow = gtins.get(gtin);
    if (gtinRow !== undefined) {
      throw new BadRequestException(
        `variants.${index}.gtin: GTIN ${gtin} is also on variant ${gtinRow + 1}`,
      );
    }
    gtins.set(gtin, index);

    const claim = (code: string, field: string) => {
      const owner = codes.get(code.toLowerCase());
      if (owner) {
        throw new BadRequestException(
          `${field}: code ${code} is already used by ${owner} in this product`,
        );
      }
      codes.set(code.toLowerCase(), field);
    };
    claim(sku, `variants.${index}.sku`);

    const aliases = [
      ...new Set((input.aliases ?? []).map((a) => a.trim()).filter(Boolean)),
    ];
    aliases.forEach((alias, aliasIndex) =>
      claim(alias, `variants.${index}.aliases.${aliasIndex}`),
    );

    return {
      id: input.id,
      gtin,
      sku,
      size: blankToNull(input.size),
      colour: blankToNull(input.colour),
      aliases,
    };
  });
}

/**
 * Checks the drafts against every other product's GTINs, SKUs and shop codes,
 * and throws a 409 naming the first clash. `productId` is the product being
 * updated (its own codes never clash).
 */
export async function assertCodesFree(
  db: Prisma.TransactionClient,
  drafts: VariantDraft[],
  productId?: string,
): Promise<void> {
  const gtins = drafts.map((d) => d.gtin);
  const codes = drafts.flatMap((d) => [d.sku, ...d.aliases]);
  const notThisProduct = productId ? { not: productId } : undefined;

  const [variants, aliases] = await Promise.all([
    db.productVariant.findMany({
      where: {
        productId: notThisProduct,
        OR: [
          { gtin: { in: gtins } },
          { sku: { in: codes, mode: 'insensitive' } },
        ],
      },
      select: { gtin: true, sku: true, product: { select: { name: true } } },
    }),
    db.skuAlias.findMany({
      where: {
        code: { in: codes, mode: 'insensitive' },
        variant: { productId: notThisProduct },
      },
      select: {
        code: true,
        variant: { select: { product: { select: { name: true } } } },
      },
    }),
  ]);

  const takenGtin = new Map(variants.map((v) => [v.gtin, v.product.name]));
  const takenCode = new Map<string, string>();
  for (const v of variants) takenCode.set(v.sku.toLowerCase(), v.product.name);
  for (const a of aliases) {
    takenCode.set(a.code.toLowerCase(), a.variant.product.name);
  }

  for (const [index, draft] of drafts.entries()) {
    const gtinOwner = takenGtin.get(draft.gtin);
    if (gtinOwner) {
      throw codeConflict(
        `variants.${index}.gtin`,
        draft.gtin,
        `GTIN ${draft.gtin} is already used by "${gtinOwner}"`,
      );
    }
    const skuOwner = takenCode.get(draft.sku.toLowerCase());
    if (skuOwner) {
      throw codeConflict(
        `variants.${index}.sku`,
        draft.sku,
        `SKU ${draft.sku} is already used by "${skuOwner}"`,
      );
    }
    for (const [aliasIndex, alias] of draft.aliases.entries()) {
      const owner = takenCode.get(alias.toLowerCase());
      if (owner) {
        throw codeConflict(
          `variants.${index}.aliases.${aliasIndex}`,
          alias,
          `Shop code ${alias} is already used by "${owner}"`,
        );
      }
    }
  }
}
