CREATE TABLE "AccountDeletionTask" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "receiptPaths" TEXT[] NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AccountDeletionTask_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AccountDeletionTask_availableAt_idx" ON "AccountDeletionTask"("availableAt");
