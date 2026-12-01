CREATE TABLE "Event" (
 "id" TEXT PRIMARY KEY, "userId" TEXT REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
 "cardId" TEXT REFERENCES "DigitalCard"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "brandId" TEXT REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "type" TEXT NOT NULL, "channel" TEXT NOT NULL DEFAULT 'direct', "dedupeKey" TEXT UNIQUE,
 "visitorHash" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "Event_userId_createdAt_idx" ON "Event"("userId","createdAt");
CREATE INDEX "Event_brandId_createdAt_idx" ON "Event"("brandId","createdAt");
CREATE INDEX "Event_cardId_type_createdAt_idx" ON "Event"("cardId","type","createdAt");
CREATE TABLE "EventDaily" ("day" DATE NOT NULL,"brandId" TEXT NOT NULL DEFAULT '',"type" TEXT NOT NULL,"channel" TEXT NOT NULL,"count" INTEGER NOT NULL,PRIMARY KEY("day","brandId","type","channel"));
