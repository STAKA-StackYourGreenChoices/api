import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  IMPORT_TEMPLATE,
  parseCategory,
  ProductImportService,
} from './product-import.service';

const HEADER =
  'gtin,sku,name,brandName,style_code,size,colour,category,description,imageUrl,carbonScoreGrams,recyclabilityPercent,verified,certifierName';
const V1_HEADER =
  'gtin,sku,name,brandName,description,imageUrl,carbonScoreGrams,recyclabilityPercent,verified,certifierName';
const csv = (...rows: string[]) => Buffer.from([HEADER, ...rows].join('\n'));

describe('ProductImportService (unit)', () => {
  const tx = {
    brand: { create: jest.fn() },
    product: { create: jest.fn(), update: jest.fn() },
    productVariant: { upsert: jest.fn(), findFirst: jest.fn() },
  };
  const prisma = {
    product: { findMany: jest.fn() },
    productVariant: { findMany: jest.fn() },
    skuAlias: { findMany: jest.fn() },
    brand: { findMany: jest.fn() },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  let service: ProductImportService;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.product.findMany.mockResolvedValue([]);
    prisma.productVariant.findMany.mockResolvedValue([]);
    prisma.skuAlias.findMany.mockResolvedValue([]);
    prisma.brand.findMany.mockResolvedValue([]);
    tx.brand.create.mockImplementation(({ data }: { data: { name: string } }) =>
      Promise.resolve({ id: `brand-${data.name}` }),
    );
    tx.product.create.mockResolvedValue({ id: 'new-product' });
    service = new ProductImportService(prisma as unknown as PrismaService);
  });

  it('groups rows with the same style code into one product with variants', async () => {
    const report = await service.import(
      csv(
        '0614141000418,TEE-S,Tee,GreenCo,TEE-01,S,Green,tops,,,2100,80,yes,GOTS',
        '4006381333931,TEE-M,Tee,GreenCo,TEE-01,M,Green,TOPS,,,,,,',
        '0012345678905,BAG-1,Tote,GreenCo,,,,BAGS,,,,,,',
      ),
      false,
    );

    expect(report).toMatchObject({
      created: 2,
      updated: 0,
      variantsCreated: 3,
      failed: 0,
      brandsCreated: ['GreenCo'],
    });
    expect(report.products[0]).toMatchObject({
      action: 'CREATE',
      styleCode: 'TEE-01',
      category: 'TOPS',
      rows: [2, 3],
      variants: 2,
    });
    expect(tx.product.create).toHaveBeenCalledTimes(2);
    expect(tx.product.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          gtin: '00614141000418',
          styleCode: 'TEE-01',
          brandId: 'brand-GreenCo',
          sustainabilityInfo: {
            create: expect.objectContaining({ certifierName: 'GOTS' }),
          },
        }),
      }),
    );
    expect(tx.productVariant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          sku: 'TEE-S',
          size: 'S',
          isPrimary: true,
        }),
      }),
    );
    expect(tx.productVariant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ sku: 'TEE-M', isPrimary: false }),
      }),
    );
  });

  it('still accepts the v1 header without the new columns', async () => {
    const report = await service.import(
      Buffer.from(`${V1_HEADER}\n0614141000418,SKU-1,Tee,GreenCo,,,,,,`),
      true,
    );
    expect(report).toMatchObject({ created: 1, failed: 0 });
  });

  it('reports an unknown category and a brand mismatch inside a style', async () => {
    const report = await service.import(
      csv(
        '0614141000418,TEE-S,Tee,GreenCo,TEE-01,S,,shirts,,,,,,',
        '4006381333931,TEE-M,Tee,GreenCo,TEE-01,M,,,,,,,,',
        '0012345678905,TEE-L,Tee,OtherCo,TEE-01,L,,,,,,,,',
      ),
      true,
    );

    expect(report.failed).toBe(2);
    expect(report.errors[0]).toMatchObject({
      row: 2,
      messages: [expect.stringContaining('category must be one of')],
    });
    expect(report.errors[1]).toMatchObject({
      row: 4,
      messages: [expect.stringContaining('differs from line 3')],
    });
  });

  it('rejects a GTIN or SKU repeated within the same file', async () => {
    const report = await service.import(
      csv(
        '0614141000418,SKU-1,A,GreenCo,,,,,,,,,,',
        '0614141000418,SKU-2,B,GreenCo,,,,,,,,,,',
        '4006381333931,sku-1,C,GreenCo,,,,,,,,,,',
      ),
      true,
    );
    expect(report.errors.map((e) => e.messages[0])).toEqual([
      'GTIN repeats line 2 of this file',
      'SKU repeats line 2 of this file',
    ]);
  });

  it('rejects a SKU that already belongs to a different variant', async () => {
    prisma.productVariant.findMany.mockResolvedValue([
      {
        gtin: '04006381333931',
        sku: 'SKU-1',
        isPrimary: true,
        product: { id: 'p1', brandId: 'b1', styleCode: null, name: 'Old' },
      },
    ]);
    const report = await service.import(
      csv('0614141000418,SKU-1,Tee,GreenCo,,,,,,,,,,'),
      true,
    );
    expect(report.errors[0].messages[0]).toContain(
      'already belongs to the variant with GTIN 04006381333931',
    );
  });

  describe('brand scope', () => {
    const scope = { brandId: 'b1', brandName: 'GreenCo' };

    it('rejects rows for another brand and never creates brands', async () => {
      const report = await service.import(
        csv(
          '0614141000418,SKU-1,Tee,GreenCo,,,,,,,,,,',
          '4006381333931,SKU-2,Tee,OtherCo,,,,,,,,,,',
        ),
        true,
        scope,
      );
      expect(report.brandsCreated).toEqual([]);
      expect(report.errors).toEqual([
        expect.objectContaining({
          row: 3,
          messages: ['brandName must be "GreenCo"'],
        }),
      ]);
      expect(prisma.brand.findMany).not.toHaveBeenCalled();
    });

    it("refuses to update another brand's product", async () => {
      prisma.productVariant.findMany.mockResolvedValue([
        {
          gtin: '00614141000418',
          sku: 'SKU-1',
          isPrimary: true,
          product: { id: 'p1', brandId: 'b2', styleCode: null, name: 'X' },
        },
      ]);
      const report = await service.import(
        csv('0614141000418,SKU-1,Tee,GreenCo,,,,,,,,,,'),
        true,
        scope,
      );
      expect(report.errors[0].messages[0]).toContain('another brand');
      expect(report.products).toEqual([]);
    });
  });

  it('writes nothing on a dry run but reports what would happen', async () => {
    const report = await service.import(
      csv('0614141000418,SKU-1,Tee,GreenCo,,,,,,,,,,'),
      true,
    );
    expect(report).toMatchObject({ dryRun: true, created: 1 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a file missing required columns', async () => {
    await expect(
      service.import(Buffer.from('gtin,name\n0614141000418,Tee'), false),
    ).rejects.toThrow(/Missing required column\(s\): sku, brandName/);
  });

  it('rejects an empty file and unreadable CSV', async () => {
    await expect(
      service.import(Buffer.from(HEADER), false),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.import(Buffer.from('gtin,sku\n"unclosed'), false),
    ).rejects.toThrow(/Could not read the CSV/);
  });

  it('accepts its own template, including a UTF-8 BOM from Excel', async () => {
    const report = await service.import(
      Buffer.from('﻿' + IMPORT_TEMPLATE),
      true,
    );
    expect(report).toMatchObject({
      created: 1,
      variantsCreated: 2,
      failed: 0,
    });
  });
});

describe('parseCategory', () => {
  it.each([
    ['TOPS', 'TOPS'],
    ['tops', 'TOPS'],
    ['Active wear', 'ACTIVEWEAR'],
    ['', null],
    ['shirts', false],
  ])('%s → %s', (input, expected) => {
    expect(parseCategory(input)).toBe(expected);
  });
});
