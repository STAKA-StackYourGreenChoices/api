-- CreateEnum
CREATE TYPE "ProductCategory" AS ENUM ('TOPS', 'BOTTOMS', 'DRESSES', 'OUTERWEAR', 'KNITWEAR', 'ACTIVEWEAR', 'INNERWEAR', 'FOOTWEAR', 'BAGS', 'ACCESSORIES', 'OTHER');

-- AlterTable
ALTER TABLE "DigitalCard" ADD COLUMN     "variantId" TEXT;

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "category" "ProductCategory",
ADD COLUMN     "styleCode" TEXT;

-- CreateTable
CREATE TABLE "ProductVariant" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "gtin" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "size" TEXT,
    "colour" TEXT,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SkuAlias" (
    "id" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "source" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SkuAlias_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_gtin_key" ON "ProductVariant"("gtin");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_sku_key" ON "ProductVariant"("sku");

-- CreateIndex
CREATE INDEX "ProductVariant_productId_idx" ON "ProductVariant"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "SkuAlias_code_key" ON "SkuAlias"("code");

-- CreateIndex
CREATE INDEX "SkuAlias_variantId_idx" ON "SkuAlias"("variantId");

-- CreateIndex
CREATE INDEX "DigitalCard_variantId_idx" ON "DigitalCard"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "Product_styleCode_key" ON "Product"("styleCode");

-- AddForeignKey
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SkuAlias" ADD CONSTRAINT "SkuAlias_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigitalCard" ADD CONSTRAINT "DigitalCard_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill: every existing product becomes a style with one primary variant
-- carrying its current GTIN and SKU, and existing cards point at it.
INSERT INTO "ProductVariant" ("id", "productId", "gtin", "sku", "isPrimary", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, p."id", p."gtin", p."sku", true, p."createdAt", p."updatedAt"
FROM "Product" p;

UPDATE "DigitalCard" c
SET "variantId" = v."id"
FROM "ProductVariant" v
WHERE v."productId" = c."productId" AND v."isPrimary" = true AND c."variantId" IS NULL;
