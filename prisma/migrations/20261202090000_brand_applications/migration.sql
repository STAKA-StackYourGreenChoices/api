ALTER TABLE "Brand" ADD COLUMN "businessDocumentPath" TEXT,
ADD COLUMN "businessDocumentMimeType" TEXT,
ADD COLUMN "applicationLogoPath" TEXT,
ADD COLUMN "reviewReason" TEXT,
ADD COLUMN "reviewedAt" TIMESTAMP(3);
