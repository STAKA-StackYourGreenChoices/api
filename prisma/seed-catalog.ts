/**
 * A large, realistic test catalog for load-testing the scanner, search,
 * imports and the brand portal: about 20 brands and 1,000 products (styles),
 * each with 1–6 size/colour variants, placeholder images, some shop-code
 * aliases, and a test shopper with paid orders to match against.
 *
 * Run: pnpm seed:catalog
 *
 * Deterministic (fixed random seed) and safe to re-run: brands are upserted
 * by name and products are skipped when their style code already exists.
 * Refuses to run in production.
 *
 * Test shopper (local only): catalog-shopper@example.com / StakaCatalog123!
 */
import * as bcrypt from 'bcryptjs';
import {
  OrderStatus,
  Prisma,
  PrismaClient,
  ProductCategory,
} from '../generated/prisma';
import { gtinCheckDigit } from '../src/products/gtin';

const PRODUCT_COUNT = Number(process.env.CATALOG_PRODUCTS ?? 1000);
const SHOPPER_EMAIL = 'catalog-shopper@example.com';
/** 890 = GS1 India; 77 marks this test range so it never meets demo GTINs. */
const GTIN_PREFIX = '89077';

if (
  process.env.NODE_ENV === 'production' ||
  process.env.APP_ENV === 'production'
) {
  console.error('seed-catalog never runs in production.');
  process.exit(1);
}

/** Small seeded PRNG (mulberry32) so every run builds the same catalog. */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = rng(20261125);
const pick = <T>(items: readonly T[]) =>
  items[Math.floor(random() * items.length)];
const between = (min: number, max: number) =>
  min + Math.floor(random() * (max - min + 1));

const BRANDS = [
  ['Terra Threads', 'Organic and recycled fibres, audited factories.'],
  ['Loop Footwear', 'Shoes designed to be resoled and recycled.'],
  ['Khadi Collective', 'Hand-spun, hand-woven cotton from cooperatives.'],
  ['Monsoon Mills', 'Rain-ready outerwear from recycled nylon.'],
  ['Neem & Indigo', 'Natural dyes on organic cotton.'],
  ['ReWeave', 'Denim and twill woven from post-consumer textile waste.'],
  ['Saathi Studio', 'Small-batch tailoring with fair wages.'],
  ['Banyan Basics', 'Everyday essentials that last.'],
  ['Kora Knits', 'Undyed wool and cotton knitwear.'],
  ['Peak Revive', 'Activewear from recycled PET.'],
  ['Jute & Co', 'Bags and accessories in jute and cork.'],
  ['Hemp House', 'Hemp blends that need little water.'],
  ['Second Bloom', 'Upcycled dresses from deadstock fabric.'],
  ['Coastline Club', 'Swim and beachwear from ocean plastic.'],
  ['Urban Ashram', 'Modest, breathable workwear.'],
  ['Little Sprout', 'Kidswear in GOTS cotton.'],
  ['Mitti Leather', 'Vegetable-tanned leather goods.'],
  ['Pebble Socks', 'Socks and innerwear in bamboo lyocell.'],
  ['Vana Wovens', 'Handloom sarees and stoles.'],
  ['Circle Outdoor', 'Repairable outdoor gear.'],
] as const;

const SHAPES: {
  category: ProductCategory;
  nouns: string[];
  sizes: string[];
}[] = [
  {
    category: ProductCategory.TOPS,
    nouns: ['Tee', 'Shirt', 'Kurta', 'Polo', 'Blouse', 'Tank'],
    sizes: ['XS', 'S', 'M', 'L', 'XL', 'XXL'],
  },
  {
    category: ProductCategory.BOTTOMS,
    nouns: ['Jeans', 'Chinos', 'Trousers', 'Shorts', 'Joggers'],
    sizes: ['28', '30', '32', '34', '36'],
  },
  {
    category: ProductCategory.DRESSES,
    nouns: ['Dress', 'Maxi Dress', 'Shirt Dress', 'Anarkali'],
    sizes: ['XS', 'S', 'M', 'L', 'XL'],
  },
  {
    category: ProductCategory.OUTERWEAR,
    nouns: ['Jacket', 'Rain Shell', 'Overshirt', 'Puffer'],
    sizes: ['S', 'M', 'L', 'XL'],
  },
  {
    category: ProductCategory.KNITWEAR,
    nouns: ['Sweater', 'Cardigan', 'Vest'],
    sizes: ['S', 'M', 'L'],
  },
  {
    category: ProductCategory.ACTIVEWEAR,
    nouns: ['Leggings', 'Running Tee', 'Track Jacket', 'Sports Bra'],
    sizes: ['XS', 'S', 'M', 'L', 'XL'],
  },
  {
    category: ProductCategory.INNERWEAR,
    nouns: ['Briefs', 'Socks', 'Vest'],
    sizes: ['S', 'M', 'L'],
  },
  {
    category: ProductCategory.FOOTWEAR,
    nouns: ['Sneakers', 'Sandals', 'Loafers', 'Kolhapuris'],
    sizes: ['6', '7', '8', '9', '10', '11'],
  },
  {
    category: ProductCategory.BAGS,
    nouns: ['Tote', 'Backpack', 'Sling Bag'],
    sizes: ['One size'],
  },
  {
    category: ProductCategory.ACCESSORIES,
    nouns: ['Scarf', 'Cap', 'Belt', 'Stole'],
    sizes: ['One size'],
  },
];
const MATERIALS = [
  'Organic Cotton',
  'Recycled Denim',
  'Hemp',
  'Linen',
  'Khadi',
  'Recycled Polyester',
  'Tencel',
  'Bamboo Lyocell',
  'Merino',
  'Cork',
];
const COLOURS = [
  ['Forest green', '2F5D3A'],
  ['Indigo', '3B4A8C'],
  ['Undyed', 'E8E1D3'],
  ['Rust', 'A9502B'],
  ['Charcoal', '3A3A3A'],
  ['Mustard', 'C99A2E'],
] as const;
const CERTIFIERS = [
  'Global Organic Textile Standard',
  'Global Recycled Standard',
  'Fair Trade',
  'OEKO-TEX Standard 100',
  'Cradle to Cradle',
];
const SHOPS = ['MYN', 'AJIO', 'NYKA', 'AMZ'];

let gtinCounter = 0;
/** The next valid GTIN-13 in the test range, stored as 14 digits. */
function nextGtin(): string {
  gtinCounter += 1;
  const body = GTIN_PREFIX + String(gtinCounter).padStart(7, '0');
  return (body + String(gtinCheckDigit(body))).padStart(14, '0');
}

const brandCode = (name: string) =>
  name
    .split(/\s+/)
    .filter((w) => /^[A-Za-z]/.test(w))
    .map((w) => w[0])
    .join('')
    .toUpperCase();

interface PlannedProduct {
  styleCode: string;
  brandName: string;
  name: string;
  category: ProductCategory;
  description: string;
  imageUrl: string;
  sustainability: Prisma.SustainabilityInfoCreateWithoutProductInput;
  variants: {
    gtin: string;
    sku: string;
    size: string;
    colour: string;
    alias?: string;
  }[];
}

function planCatalog(): PlannedProduct[] {
  const products: PlannedProduct[] = [];
  for (let i = 0; i < PRODUCT_COUNT; i++) {
    const [brandName] = BRANDS[i % BRANDS.length];
    const shape = pick(SHAPES);
    const material = pick(MATERIALS);
    const noun = pick(shape.nouns);
    const [colour, hex] = pick(COLOURS);
    const styleCode = `${brandCode(brandName)}-${shape.category.slice(0, 3)}-${String(i + 1).padStart(4, '0')}`;
    const name = `${material} ${noun}`;

    const sizeCount = Math.min(shape.sizes.length, between(1, 6));
    const start = between(0, shape.sizes.length - sizeCount);
    const sizes = shape.sizes.slice(start, start + sizeCount);
    const verified = random() < 0.45;

    products.push({
      styleCode,
      brandName,
      name,
      category: shape.category,
      description: `${name} by ${brandName}, in ${colour.toLowerCase()}.`,
      imageUrl: `https://placehold.co/600x750/${hex}/F6F3EC/png?text=${encodeURIComponent(noun)}`,
      sustainability: {
        carbonScoreGrams: between(300, 18_000),
        recyclabilityPercent: between(10, 100),
        verified,
        verifiedAt: verified ? new Date('2026-06-01') : null,
        certifierName: verified ? pick(CERTIFIERS) : null,
      },
      variants: sizes.map((size) => {
        const sku = `${styleCode}-${size.replace(/\s+/g, '').toUpperCase()}`;
        return {
          gtin: nextGtin(),
          sku,
          size,
          colour,
          alias:
            random() < 0.2
              ? `${pick(SHOPS)}-${String(between(100000, 999999))}`
              : undefined,
        };
      }),
    });
  }
  return products;
}

async function main() {
  const prisma = new PrismaClient();
  try {
    const brandIds = new Map<string, string>();
    for (const [name, description] of BRANDS) {
      const brand = await prisma.brand.upsert({
        where: { name },
        update: {},
        create: {
          name,
          status: 'ACTIVE',
          description,
          logoUrl: `https://placehold.co/200x200/2F5D3A/F6F3EC/png?text=${encodeURIComponent(brandCode(name))}`,
        },
        select: { id: true },
      });
      brandIds.set(name, brand.id);
    }

    const plan = planCatalog();
    const existing = new Set(
      (
        await prisma.product.findMany({
          where: { styleCode: { in: plan.map((p) => p.styleCode) } },
          select: { styleCode: true },
        })
      ).map((p) => p.styleCode),
    );
    const todo = plan.filter((p) => !existing.has(p.styleCode));
    const usedAliases = new Set<string>();

    let written = 0;
    for (let i = 0; i < todo.length; i += 50) {
      const batch = todo.slice(i, i + 50);
      await prisma.$transaction(
        batch.map((product) => {
          const [primary] = product.variants;
          return prisma.product.create({
            data: {
              gtin: primary.gtin,
              sku: primary.sku,
              name: product.name,
              description: product.description,
              imageUrl: product.imageUrl,
              category: product.category,
              styleCode: product.styleCode,
              brandId: brandIds.get(product.brandName)!,
              sustainabilityInfo: { create: product.sustainability },
              variants: {
                create: product.variants.map((variant, index) => {
                  const alias =
                    variant.alias && !usedAliases.has(variant.alias)
                      ? variant.alias
                      : undefined;
                  if (alias) usedAliases.add(alias);
                  return {
                    gtin: variant.gtin,
                    sku: variant.sku,
                    size: variant.size,
                    colour: variant.colour,
                    isPrimary: index === 0,
                    aliases: alias ? { create: [{ code: alias }] } : undefined,
                  };
                }),
              },
            },
            select: { id: true },
          });
        }),
      );
      written += batch.length;
      process.stdout.write(`\r${written}/${todo.length} products`);
    }
    if (todo.length) process.stdout.write('\n');

    // A shopper with paid orders: some lines use our SKUs, some shop codes.
    const shopper = await prisma.user.upsert({
      where: { email: SHOPPER_EMAIL },
      update: {},
      create: {
        email: SHOPPER_EMAIL,
        name: 'Catalog Shopper',
        password: await bcrypt.hash('StakaCatalog123!', 10),
        emailVerified: true,
      },
      select: { id: true },
    });
    const hasOrders = await prisma.order.count({
      where: { userId: shopper.id },
    });
    const orderLines = plan.slice(0, 12).map((product, index) => {
      const variant = product.variants[index % product.variants.length];
      return {
        sku: (index % 3 === 2 && variant.alias) || variant.sku,
        quantity: 1,
        unitPrice: between(800, 6000) * 100,
      };
    });
    if (!hasOrders) {
      for (let i = 0; i < orderLines.length; i += 4) {
        const items = orderLines.slice(i, i + 4);
        await prisma.order.create({
          data: {
            userId: shopper.id,
            status: i === 8 ? OrderStatus.PENDING : OrderStatus.PAID,
            subtotal: items.reduce((sum, item) => sum + item.unitPrice, 0),
            items: { create: items },
          },
        });
      }
    }

    const variantCount = plan.reduce((n, p) => n + p.variants.length, 0);
    console.log(
      `Catalog ready: ${BRANDS.length} brands, ${plan.length} products, ${variantCount} variants (${todo.length} new). ` +
        `Shopper ${SHOPPER_EMAIL} has ${hasOrders || 3} orders.`,
    );
    console.log('Scan any of these to try a non-primary variant:');
    console.table(
      plan
        .filter((p) => p.variants.length > 1)
        .slice(0, 5)
        .map((p) => ({
          product: p.name,
          size: p.variants[1].size,
          barcode: p.variants[1].gtin.slice(1),
        })),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
