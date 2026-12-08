ALTER TABLE "User" ADD COLUMN "pointsBalance" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "RewardRule" ("key" TEXT PRIMARY KEY,"points" INTEGER NOT NULL,"dailyCap" INTEGER NOT NULL DEFAULT 100,"enabled" BOOLEAN NOT NULL DEFAULT true,"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,CHECK("points">=0 AND "dailyCap">=0));
INSERT INTO "RewardRule" ("key","points") VALUES ('PIECE_VERIFIED',10),('FIRST_SHARE',5),('WARDROBE_SHARED',5),('TEN_VIEWS',1),('PHONE_VERIFIED',5);
CREATE TABLE "PointsEntry" ("id" TEXT PRIMARY KEY,"userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,"brandId" TEXT,"ruleKey" TEXT,"actionKey" TEXT NOT NULL UNIQUE,"amount" INTEGER NOT NULL,"remaining" INTEGER NOT NULL DEFAULT 0,"reason" TEXT,"expiresAt" TIMESTAMP(3),"reversedAt" TIMESTAMP(3),"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,CHECK("remaining">=0));
CREATE INDEX "PointsEntry_userId_createdAt_idx" ON "PointsEntry"("userId","createdAt");
CREATE INDEX "PointsEntry_userId_brandId_createdAt_idx" ON "PointsEntry"("userId","brandId","createdAt");
CREATE INDEX "PointsEntry_expiresAt_remaining_idx" ON "PointsEntry"("expiresAt","remaining");
