-- CreateEnum
CREATE TYPE "ReceiptAnalysisStatus" AS ENUM ('PENDING', 'DONE', 'UNREADABLE', 'FAILED');

-- CreateTable
CREATE TABLE "ReceiptAnalysis" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "status" "ReceiptAnalysisStatus" NOT NULL DEFAULT 'PENDING',
    "fileHash" TEXT NOT NULL,
    "source" TEXT,
    "text" TEXT,
    "shopName" TEXT,
    "purchaseDate" TIMESTAMP(3),
    "totalMinor" INTEGER,
    "lines" JSONB,
    "brandMatch" BOOLEAN,
    "productMatch" BOOLEAN,
    "dateOk" BOOLEAN,
    "score" INTEGER,
    "duplicateOfClaimId" TEXT,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ReceiptAnalysis_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReceiptAnalysis_claimId_key" ON "ReceiptAnalysis"("claimId");

-- CreateIndex
CREATE INDEX "ReceiptAnalysis_fileHash_idx" ON "ReceiptAnalysis"("fileHash");

-- CreateIndex
CREATE INDEX "ReceiptAnalysis_status_createdAt_idx" ON "ReceiptAnalysis"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "ReceiptAnalysis" ADD CONSTRAINT "ReceiptAnalysis_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "OwnershipClaim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

