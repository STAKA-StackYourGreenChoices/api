-- AlterTable
ALTER TABLE "DigitalCard" ADD COLUMN     "showInWardrobe" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "WardrobeShare" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "WardrobeShare_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WardrobeShare_slug_key" ON "WardrobeShare"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "WardrobeShare_userId_key" ON "WardrobeShare"("userId");

-- AddForeignKey
ALTER TABLE "WardrobeShare" ADD CONSTRAINT "WardrobeShare_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

