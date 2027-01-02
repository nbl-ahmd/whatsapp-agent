-- AlterTable
ALTER TABLE "WhatsAppAccount" ADD COLUMN "adDatasetId" TEXT;

-- CreateTable
CREATE TABLE "AdClick" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "whatsappAccountId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "adId" TEXT,
    "clickId" TEXT,
    "headline" TEXT,
    "url" TEXT,
    "at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdClick_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdResult" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clickId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'kept',
    "error" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdResult_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdClick_messageId_key" ON "AdClick"("messageId");

-- CreateIndex
CREATE INDEX "AdClick_organizationId_at_idx" ON "AdClick"("organizationId", "at");

-- CreateIndex
CREATE INDEX "AdClick_contactId_at_idx" ON "AdClick"("contactId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "AdResult_sourceKey_key" ON "AdResult"("sourceKey");

-- CreateIndex
CREATE INDEX "AdResult_organizationId_at_idx" ON "AdResult"("organizationId", "at");

-- CreateIndex
CREATE INDEX "AdResult_clickId_idx" ON "AdResult"("clickId");

-- AddForeignKey
ALTER TABLE "AdClick" ADD CONSTRAINT "AdClick_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdClick" ADD CONSTRAINT "AdClick_whatsappAccountId_fkey" FOREIGN KEY ("whatsappAccountId") REFERENCES "WhatsAppAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdClick" ADD CONSTRAINT "AdClick_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdResult" ADD CONSTRAINT "AdResult_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdResult" ADD CONSTRAINT "AdResult_clickId_fkey" FOREIGN KEY ("clickId") REFERENCES "AdClick"("id") ON DELETE CASCADE ON UPDATE CASCADE;
