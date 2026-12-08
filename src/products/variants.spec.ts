import { BadRequestException, ConflictException } from '@nestjs/common';
import { assertCodesFree, draftVariants } from './variants';

describe('draftVariants', () => {
  it('normalises GTINs to 14 digits and trims text', () => {
    const [variant] = draftVariants([
      {
        gtin: '0614141000418',
        sku: ' TEE-M ',
        size: ' M ',
        colour: '',
        aliases: [' MYN-1 ', 'MYN-1', ''],
      },
    ]);

    expect(variant).toEqual({
      id: undefined,
      gtin: '00614141000418',
      sku: 'TEE-M',
      size: 'M',
      colour: null,
      aliases: ['MYN-1'],
    });
  });

  it('rejects an empty list', () => {
    expect(() => draftVariants([])).toThrow(BadRequestException);
  });

  it('names the row with an invalid GTIN', () => {
    expect(() =>
      draftVariants([
        { gtin: '0614141000418', sku: 'A' },
        { gtin: '0614141000419', sku: 'B' },
      ]),
    ).toThrow(/variants\.1\.gtin/);
  });

  it('rejects the same GTIN twice in one product', () => {
    expect(() =>
      draftVariants([
        { gtin: '0614141000418', sku: 'A' },
        { gtin: '00614141000418', sku: 'B' },
      ]),
    ).toThrow(/variants\.1\.gtin.*variant 1/);
  });

  it('rejects a SKU reused as another variant shop code, ignoring case', () => {
    expect(() =>
      draftVariants([
        { gtin: '0614141000418', sku: 'TEE-S' },
        { gtin: '4006381333931', sku: 'TEE-M', aliases: ['tee-s'] },
      ]),
    ).toThrow(/variants\.1\.aliases\.0/);
  });
});

describe('assertCodesFree', () => {
  const db = (variants: unknown[] = [], aliases: unknown[] = []) =>
    ({
      productVariant: { findMany: jest.fn().mockResolvedValue(variants) },
      skuAlias: { findMany: jest.fn().mockResolvedValue(aliases) },
    }) as never;
  const drafts = draftVariants([
    { gtin: '0614141000418', sku: 'TEE-S' },
    { gtin: '4006381333931', sku: 'TEE-M', aliases: ['MYN-9'] },
  ]);

  it('passes when nothing clashes', async () => {
    await expect(assertCodesFree(db(), drafts)).resolves.toBeUndefined();
  });

  it('returns a 409 naming the clashing GTIN and its row', async () => {
    const error = await assertCodesFree(
      db([
        {
          gtin: '04006381333931',
          sku: 'OTHER',
          product: { name: 'Hemp Shirt' },
        },
      ]),
      drafts,
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      field: 'variants.1.gtin',
      code: '04006381333931',
      message: expect.stringContaining('Hemp Shirt'),
    });
  });

  it('treats another product shop code as taken for a SKU', async () => {
    const error = await assertCodesFree(
      db([], [{ code: 'tee-m', variant: { product: { name: 'Old Tee' } } }]),
      drafts,
    ).catch((e: unknown) => e);

    expect((error as ConflictException).getResponse()).toMatchObject({
      field: 'variants.1.sku',
      code: 'TEE-M',
    });
  });

  it('excludes the product being updated from the search', async () => {
    const client = db();
    await assertCodesFree(client, drafts, 'prod-1');
    const { productVariant } = client as unknown as {
      productVariant: { findMany: jest.Mock };
    };
    expect(productVariant.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ productId: { not: 'prod-1' } }),
      }),
    );
  });
});
